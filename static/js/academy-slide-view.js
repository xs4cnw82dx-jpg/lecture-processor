/* Slides for the beamer, the presenter's second screen and the editor's beamer preview.
   Every slide is laid out on one canvas of 1280 × 720 and scaled as a whole, so it looks the
   same on every screen and never scrolls. A beamer that is wider gives the slide extra width;
   how a slide is divided is always decided at 1280, so every screen shows the same parts. */
(function (root) {
  'use strict';

  var doc = document;
  var el = root.Xped.dom.el;
  var WIDTH = 1280;
  var HEIGHT = 720;
  var WIDEST = 1480;
  var POLLS = ['mcq', 'image_choice', 'myth_fact', 'scale', 'wordcloud', 'ranking', 'reflection', 'balance_scale', 'mini_plan', 'profile_form'];
  var MEDIA = ['image', 'custom_visual', 'video', 'hotspot'];
  // The sides of a biopsychosocial block, in the order of its tabs.
  var TRIAD = ['bio', 'psycho', 'social'];
  // Text shrinks in these steps before a slide is shown in parts. The last steps are for one block that fills a slide.
  var ZOOMS = ['100', '94', '88'];
  var LAST_ZOOMS = ['80', '72', '64'];
  // Text that fills less than this share of the slide is shown in these larger steps, as far as it fits.
  var SPARSE = 0.5;
  var LARGER = ['125', '112'];
  // Larger text still leaves this much of the room free.
  var ROOMY = 0.85;
  // Words in a drawing smaller than this, in canvas pixels, cannot be read from the back of a room.
  var READABLE = 15;
  // The sizes, in percent, that the texts of the start screen step through until they fit.
  var LOBBY_SIZES = ['100', '88', '76', '64'];
  // The steps, in percent, that the heading and the promise above the QR code take, together with the QR code, until the
  // card fits on the screen (academy-slide.css).
  var CARD_SIZES = ['100', '95', '90', '85', '80', '75', '70'];
  // The smallest height, in canvas pixels, at which the start screen still shows its picture.
  var LOBBY_ART = 160;
  // A list of this many choices goes to two columns in the last steps, before its text gets smaller still.
  var MANY = 7;


  /* Safari applies the zoom of a slide with much text twice to lengths in container units (cqw, cqh), so a
     picture with points sized by them came out smaller by that zoom. Measured once on a small zoomed container:
     the style sheet then makes up for it, and nothing changes in a browser that sizes them right. */
  var unitsChecked = false;
  function checkZoomedUnits() {
    if (unitsChecked) return;
    unitsChecked = true;
    var probe = el('div', 'xp-zoom-probe');
    probe.append(el('div'));
    doc.body.append(probe);
    var twice = probe.firstChild.getBoundingClientRect().width < probe.getBoundingClientRect().width * 0.75;
    probe.remove();
    if (twice) doc.documentElement.dataset.zoomedUnits = 'twice';
  }

  var mounts = 0;
  /* Scales one canvas to the largest size that fits its host. With `wide` it also uses the room beside 16:9. */
  function mount(host, how) {
    checkZoomedUnits();
    var box = el('div', 'xp-canvas-box');
    // The page's policy has no inline styles, so the scale lives in a small sheet of its own.
    var sheet = new CSSStyleSheet();
    var id = String(++mounts);
    box.dataset.canvas = id;
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat(sheet);
    var canvas = el('div', 'xp-canvas');
    box.append(canvas);
    host.replaceChildren(box);
    var now = 0;
    function scale() {
      var style = getComputedStyle(host);
      var width = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      var height = host.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (width <= 0) return;
      var factor = width / WIDTH;
      // A host without a height of its own takes the height of the scaled canvas.
      if (!host.hasAttribute('data-canvas-width') && height > 0) factor = Math.min(factor, height / HEIGHT);
      var across = how && how.wide ? Math.max(WIDTH, Math.min(WIDEST, Math.floor(width / factor))) : WIDTH;
      sheet.replaceSync('.xp-canvas-box[data-canvas="' + id + '"]{--canvas-scale:' + factor.toFixed(4) + ';--canvas-width:' + across + '}');
      if (across === now) return;
      now = across;
      var shown = canvas.firstElementChild;
      if (shown && shown.refit) {
        shown.refit();
        if (how && how.onRefit) how.onRefit(shown);
      }
    }
    // A host whose height follows the canvas (data-canvas-width) changes size when it scales, inside the observer
    // that watches it; it scales in the next frame, so Safari does not report a loop of resizes. A host with a
    // height of its own, such as the beamer's stage, scales at once.
    var follows = host.hasAttribute('data-canvas-width');
    var frame = 0;
    var observer = new ResizeObserver(function () {
      if (!follows) return scale();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(scale);
    });
    observer.observe(host);
    scale();
    return {
      canvas: canvas,
      show: function (node) {
        canvas.replaceChildren(node);
        if (!node.layoutSlide) return;
        canvas.classList.add('is-measuring');
        node.layoutSlide();
        canvas.classList.remove('is-measuring');
        node.refit();
      },
      destroy: function () {
        cancelAnimationFrame(frame);
        observer.disconnect();
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(function (other) { return other !== sheet; });
      },
    };
  }

  var STOP = new Set(('de het een en of in op aan als je jij jou jouw u ik wij we zij er dat dit die der die das ein eine und oder im am ' +
    'bij van voor met om te is zijn wat welk welke waar hoe wie bei von für mit zu ist sind was welche wo wie wer du dein deine sie ' +
    'ook nu heb hebt heeft goed auch jetzt hast hat').split(' '));
  function contentWords(text) {
    return new Set(String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
      .filter(function (word) { return word && !STOP.has(word); }));
  }
  function sameMeaning(a, b) {
    // The same words say the same, also when they are too few to compare.
    var plain = function (text) { return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); };
    if (plain(a) && plain(a) === plain(b)) return true;
    var first = contentWords(a), second = contentWords(b);
    var small = first.size <= second.size ? first : second;
    var large = small === first ? second : first;
    if (small.size < 3) return false;
    var shared = Array.from(small).filter(function (word) { return large.has(word); }).length;
    return shared / small.size >= 0.75;
  }

  /* The size of the smallest words in a drawing, as it is placed now. */
  function smallestWords(svg) {
    var view = svg.viewBox && svg.viewBox.baseVal;
    if (!view || !view.width) return Infinity;
    var sizes = Array.from(svg.querySelectorAll('text')).map(function (text) { return parseFloat(getComputedStyle(text).fontSize); })
      .filter(function (size) { return size > 0; });
    if (!sizes.length) return Infinity;
    var scale = Math.min(svg.clientWidth / view.width, svg.clientHeight / view.height);
    return Math.min.apply(null, sizes) * scale;
  }

  /* One heading per slide. "Fabel of feit: meer pijn is meer schade?" above that same statement
     becomes "Fabel of feit"; a title that only repeats the question makes way for the question. */
  function headings(title, question) {
    if (!question) return { title: title, question: '' };
    var colon = title.indexOf(':');
    if (colon > 2 && sameMeaning(title.slice(colon + 1), question)) return { title: title.slice(0, colon).trim(), question: question };
    if (title && !sameMeaning(title, question)) return { title: title, question: question };
    return { title: question, question: '' };
  }

  // A question whose right answer the presenter can show. The server closes it while that answer is shown.
  function hasRightAnswer(block) {
    return block.type === 'myth_fact' || (block.type === 'mcq' && block.data && block.data.graded !== false) || (block.type === 'image_choice' && block.data && block.data.graded);
  }
  /* The answers are closed by hand, or all of them by the right answer when every question on the slide has one.
     A written answer next to such a question stays open, so the presenter can still close it by hand. */
  function answersClosed(slide, session) {
    var questions = (slide && slide.blocks || []).filter(function (block) { return POLLS.includes(block.type); });
    return !!(session.votingLocked || (session.revealCorrect && questions.length && questions.every(hasRightAnswer)));
  }
  // Opening the answers also takes the right answer away, because it keeps them closed as well.
  function lockChange(slide, session) {
    return answersClosed(slide, session) ? { votingLocked: false, revealCorrect: false } : { votingLocked: true };
  }

  // Name the question at the time of the click, before a request or a message to the beamer can be delayed.
  function targetControls(patch, session, slide) {
    if (!slide || patch.controlsFor || 'currentSlideIndex' in patch) return patch;
    var controls = ['resultsVisible', 'votingLocked', 'revealCorrect', 'spotlightSessionId', 'pickRandomSpotlight', 'slidePart'];
    if (!controls.some(function (key) { return key in patch; })) return patch;
    return Object.assign({}, patch, { controlsFor: { slide: Number(session.currentSlideIndex), stepId: slide.stepId } });
  }

  // Until edited slides arrive, keep the old numbering but apply moderation and the end of the meeting
  // immediately. Never put the answers of a different question on the slide still on screen.
  function duringRefresh(data, session, slide) {
    if (data.session.status === 'ended') return data;
    if (slide && slide.stepId === data.session.currentStepId) {
      return Object.assign({}, data, { session: Object.assign({}, data.session, { currentSlideIndex: session.currentSlideIndex }) });
    }
    return Object.assign({}, data, {
      session: Object.assign({}, session, { resultsVisible: false, revealCorrect: false, spotlightSessionId: '' }),
      aggregates: {}, answeredCount: 0, spotlightAnswer: null,
    });
  }

  /* What the presenter can do on this slide. The beamer and the second screen offer the same. */
  function controls(slide, session, participantCount) {
    var blocks = slide && session.status !== 'ended' ? slide.blocks || [] : [];
    var balance = blocks.some(function (block) { return block.type === 'balance_scale'; });
    var graded = blocks.some(hasRightAnswer);
    return {
      // The button to close the answers says which way it goes.
      closed: answersClosed(slide, session),
      results: !!(blocks.length && slide.hasInteractive),
      reveal: graded && !!session.resultsVisible,
      balance: balance,
      // Nobody can be picked before the first phone has joined.
      pick: balance && (!!session.spotlightSessionId || participantCount > 0),
      another: balance && !!session.spotlightSessionId,
      lock: !!(blocks.length && slide.hasInteractive),
    };
  }

  // A delayed press on the notes screen must never show an answer for a different question or
  // skip a stage already taken on the projector. A change to the number of votes alone is harmless.
  function stepPosition(session, slide, waiting, turned) {
    // Back requests part 99 until the server confirms the actual last part of the slide.
    var part = session.slidePart || 0;
    var parts = session.slideParts;
    if (parts && parts.slide === session.currentSlideIndex && parts.count) part = Math.min(part, parts.count - 1);
    return [slide?.stepId, session.currentSlideIndex, part, session.cardPage || 0,
      !!session.resultsVisible, !!session.revealCorrect, waiting || '', (turned || []).join(',')].join('|');
  }

  // Keep the focused control's native Space action. Holding a clicker must not race through
  // the answers, or activate a button that just received focus inside the confirmation dialog.
  function presenterShortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || typeof event.key !== 'string') return false;
    if (event.target.isContentEditable || event.target.closest('input, textarea, select') || doc.querySelector('.app-select-menu.visible')) return false;
    if (event.repeat) {
      if (['ArrowRight', 'PageDown', ' ', 'ArrowLeft', 'PageUp', 'Enter'].includes(event.key)) event.preventDefault();
      return false;
    }
    return !doc.querySelector('dialog[open]') && !(event.key === ' ' && event.target.closest('button, a, summary'));
  }

  /* The change one step forward or back makes. A slide that needs two screens shows its second half first. */
  function step(session, total, node, delta, followPages) {
    if (session.status !== 'ended' && node && node.partCount) {
      if (delta > 0) {
        var reveal = node.nextReveal();
        if (reveal) return reveal;
      }
      // Written answers that need more than one page are shown page by page, before the next part or slide.
      // The page names its slide and part, so a late page turn never lands on another part.
      // Only the leading beamer sets the page boundaries. Followers stop at its last page.
      if (session.resultsVisible && node.pageCount && !(followPages && delta > 0 && onLastPage(session))) {
        var page = node.currentPage() + delta;
        if (page >= 0 && page < node.pageCount()) {
          return { cardPage: page, cardPageOf: { slide: Number(session.currentSlideIndex) || 0, part: node.currentPart() } };
        }
      }
      var part = node.currentPart() + delta;
      if (part >= 0 && part < node.partCount()) return { slidePart: part };
    }
    var now = Number(session.currentSlideIndex) || 0;
    var target = Math.max(0, Math.min(total, now + delta));
    // Going back arrives at the end of the slide before.
    return target === now ? null : { currentSlideIndex: target, slidePart: delta < 0 ? 99 : 0 };
  }

  /* Whether the session stands on the last page of written answers that the beamer stored for this slide part. */
  function onLastPage(session) {
    var pages = session.cardPages;
    var here = !!pages && pages.slide === (Number(session.currentSlideIndex) || 0) && pages.part === (Number(session.slidePart) || 0);
    return here && Array.isArray(pages.starts) && (Number(session.cardPage) || 0) >= pages.starts.length - 1;
  }

  /* Course files need the author's sign-in, so a picture is fetched once and shown from memory. */
  function mediaSource(getClient) {
    var cache = {};
    // Slow storage answers 503 with Retry-After: the picture is asked for again after that wait, a few times.
    function download(client, url, triesLeft) {
      return client.authFetch(url).then(function (resp) {
        if (resp.status === 503 && triesLeft > 1) {
          var wait = Math.min(10, Number(resp.headers.get('Retry-After')) || 2) * 1000;
          return new Promise(function (resolve) { setTimeout(resolve, wait); }).then(function () {
            return download(client, url, triesLeft - 1);
          });
        }
        if (!resp.ok) throw new Error('unavailable');
        return resp.blob();
      });
    }
    return function (node, url) {
      if (!url) return;
      if (!url.startsWith('/api/')) {
        node.src = url;
        return;
      }
      var client = getClient();
      if (!client) return;
      // One download per picture, even when the stage re-renders while it is loading.
      cache[url] = cache[url] || download(client, url, 5).then(function (blob) {
        return URL.createObjectURL(blob);
      }).catch(function () {
        delete cache[url];
        return '';
      });
      cache[url].then(function (objUrl) {
        if (objUrl) node.src = objUrl;
        // Without a source the browser never fires the error that the slide and preloader wait for.
        else if (node.tagName === 'IMG') node.dispatchEvent(new Event('error'));
      });
    };
  }

  /* Pictures fetched and decoded before the slides that show them, so a slide has its pictures in its first frame.
     Each picture is asked for exactly as the slide's own <img> asks for it, through the same setMediaSource.
     keep(urls) fetches these pictures at once and holds them decoded, and lets go of the others; browse(urls)
     fetches pictures for later, one at a time and at a low priority, whenever the kept ones are there and the page
     has time, and does not hold them: their files are then at hand for keep. stop() ends both. */
  function preloader(setMediaSource) {
    var held = new Map();
    var nearby = Promise.resolve();
    var queue = [];
    var browsing = false;
    var turn = 0;
    function load(url, low) {
      var img = new Image();
      img.decoding = 'async';
      if (low) img.fetchPriority = 'low';
      var done = new Promise(function (resolve) {
        // A stalled picture must let both the nearby slides and the background queue move on.
        var timer = setTimeout(finish, 10000);
        function finish() { clearTimeout(timer); resolve(); }
        img.addEventListener('load', function () { img.decode().then(finish, finish); }, { once: true });
        img.addEventListener('error', finish, { once: true });
      });
      setMediaSource(img, url);
      return { img: img, done: done };
    }
    function idle() {
      return new Promise(function (resolve) {
        if (root.requestIdleCallback) root.requestIdleCallback(resolve, { timeout: 2000 });
        else setTimeout(resolve, 200);
      });
    }
    // The pictures near the slide shown now, also when another slide is shown meanwhile, and then a quiet moment.
    function nearbyFirst() {
      var waited = nearby;
      return waited.then(idle).then(function () { return waited === nearby ? null : nearbyFirst(); });
    }
    function browseNext() {
      if (browsing || !queue.length) return;
      browsing = true;
      var started = turn;
      nearbyFirst().then(function () {
        var url = started === turn && queue.shift();
        return url && !held.has(url) ? load(url, true).done : null;
      }).then(function () {
        browsing = false;
        browseNext();
      });
    }
    function keep(urls) {
      var wanted = new Set(urls);
      held.forEach(function (_, url) { if (!wanted.has(url)) held.delete(url); });
      wanted.forEach(function (url) { if (!held.has(url)) held.set(url, load(url, false)); });
      nearby = Promise.all(Array.from(wanted, function (url) { return held.get(url).done; }));
      return nearby;
    }
    return {
      keep: keep,
      browse: function (urls) {
        queue = urls.slice();
        browseNext();
      },
      stop: function () {
        turn += 1;
        queue = [];
        keep([]);
      },
    };
  }

  function formatCode(code) {
    var text = String(code || '');
    return text.length === 6 ? text.slice(0, 3) + ' ' + text.slice(3) : text;
  }
  function joinUrl(code) { return location.origin + '/doe-mee/' + encodeURIComponent(code); }

  /* The line of the start screen that says how to join without the camera holds the address, which this screen fills
     in itself. A course stores its own words for that line with JOIN_ADDRESS where the address goes, as the room's
     own line does ("Of ga naar {address} en vul deze code in."), so the mark survives a translation. */
  var JOIN_ADDRESS = '{address}';
  // After an opening bracket or quote, and before a closing one or a punctuation mark, the address needs no space.
  var OPENS = /[([{«„“‘"'¿¡]$/;
  var CLOSES = /^[.,;:!?)\]}»”“’'"…]/;
  /* The words before and after the address, without the spaces beside it. A text without the mark keeps all its words
     before the address, so the address is always shown. */
  function joinLineParts(text) {
    var value = String(text || '');
    var at = value.indexOf(JOIN_ADDRESS);
    if (at < 0) return { before: value.trim(), after: '' };
    return { before: value.slice(0, at).trim(), after: value.slice(at + JOIN_ADDRESS.length).split(JOIN_ADDRESS).join('').trim() };
  }
  // The spaces between the words and the address: [before it, after it].
  function joinSpaces(before, after) {
    return [before && !OPENS.test(before) ? ' ' : '', after && !CLOSES.test(after) ? ' ' : ''];
  }
  /* The join line to store for the words around the address. Without words it is '', the room's own line. */
  function joinLineText(before, after) {
    var words = [before, after].map(function (part) { return String(part || '').split(JOIN_ADDRESS).join('').trim(); });
    if (!words[0] && !words[1]) return '';
    var spaces = joinSpaces(words[0], words[1]);
    return words[0] + spaces[0] + JOIN_ADDRESS + spaces[1] + words[1];
  }

  // The three colours of the xPED logo. A card takes its colour from its own id, so the colour stays the same
  // between polls and after a reload, and says nothing about who wrote it.
  var OUTLINES = ['blue', 'yellow', 'mint'];
  function outlineOf(id) {
    var text = String(id || '');
    var hash = 2166136261;
    for (var i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return OUTLINES[(hash >>> 0) % OUTLINES.length];
  }

  /* The answers of a word cloud as cards, the most frequent first. The editor's preview and a server of the
     previous version give only words and counts. */
  function wordCards(agg) {
    if (agg && Array.isArray(agg.items)) return agg.items;
    return ((agg && agg.words) || []).map(function (entry) {
      return { id: 'word:' + entry.word, text: entry.word, count: entry.count, hidden: false };
    });
  }

  /* The texts that slides show the room, in every language (academy_language.room_messages), so the room reads
     the language that is presented, whatever the presenter's own. A page without them uses its own language. */
  var roomCatalog = null;
  function roomTranslator(lang) {
    if (roomCatalog === null) {
      var node = doc.getElementById('xp-room-messages');
      try { roomCatalog = node ? JSON.parse(node.textContent) || {} : {}; } catch (_) { roomCatalog = {}; }
    }
    var messages = roomCatalog[lang];
    if (!messages) return null;
    var locale = lang === 'de' ? 'de-DE' : 'nl-NL';
    var cardinals = new Intl.PluralRules(locale);
    var number = new Intl.NumberFormat(locale);
    function fill(text, values, count) {
      return text.replace(/#|\{(\w+)\}/g, function (field, name) {
        if (field === '#') return count === undefined ? field : number.format(count);
        return values && values[name] != null ? values[name] : field;
      });
    }
    // The same messages as academy-locale.js reads: plain text with {fields}, or a count with its choices.
    return function (key, values) {
      var message = messages[key];
      if (message === undefined) return null;
      if (typeof message === 'string') return fill(message, values);
      var count = values ? values[message.plural] : undefined;
      if (!Number.isInteger(count)) return null;
      var choices = message.choices;
      var text = choices['=' + count] !== undefined ? choices['=' + count] : choices[cardinals.select(count)] !== undefined ? choices[cardinals.select(count)] : choices.other;
      return fill(text, values, count);
    };
  }

  function create(options) {
    var uiText = options.uiText;
    var Model = root.XpedElearningModel;
    var Blocks = root.XpedElearningBlocks;
    // What the room reads follows the language the slides are shown in; the presenter's buttons stay in the
    // presenter's language.
    var rooms = {};
    function roomText(key, values) {
      var lang = options.lang();
      if (!(lang in rooms)) rooms[lang] = roomTranslator(lang);
      var said = rooms[lang] && rooms[lang](key, values);
      return said === null || said === undefined ? uiText(key, values) : said;
    }

    function loc(value) { return Model.getLocalized(value, options.lang(), options.courseLang()); }

    // When the heading drops a repeated question or a label drops outer spaces, keep only the visible part of each run.
    function authored(tag, className, value, shown = loc(value)) {
      var node = el(tag, className, shown);
      if (!value?._format) return node;
      var text = loc(value);
      if (shown === text) return root.XpedInline.paint(node, value, options.lang(), options.courseLang());
      return root.XpedInline.excerpt(node, text, root.XpedInline.runs(value, options.lang(), options.courseLang()));
    }

    function motionControl(button, action) {
      button.hidden = !action;
      if (!action || action === button.dataset.action) return;
      button.dataset.action = action;
      var label = action === 'play' ? uiText('motion.play') : action === 'stop' ? uiText('motion.stop') : uiText('motion.replay');
      button.title = button.dataset.key ? label + ' (' + button.dataset.key + ')' : label;
      button.replaceChildren(root.XpedElearningIcons.icon(action === 'play' ? 'play' : action === 'stop' ? 'pause' : 'refresh', 18),
        el('span', 'xp-dock-label', label));
    }

    // Keep the button in place while its tooltip and accessible description say what the next press does.
    function nextControl(button, patch, waiting, endDialog) {
      var finish = !waiting && !patch && options.slides().length > 0;
      button.disabled = !options.slides().length;
      if (finish) button.setAttribute('aria-haspopup', 'dialog');
      else button.removeAttribute('aria-haspopup');
      var hint = waiting === 'motion' ? uiText('motion.play') : waiting ? uiText('presenter.nextStatement') : finish ? uiText('presenter.endConfirmTitle')
        : patch?.revealCorrect ? uiText('presenter.revealAnswer') : patch?.resultsVisible ? uiText('presenter.showResults') : '';
      button.setAttribute('aria-label', hint ? uiText('presenter.next') : uiText('presenter.nextSlide'));
      button.title = hint || uiText('presenter.nextSlide');
      // Another screen may have moved on, or the last question may just have received its first answer.
      if (!finish && endDialog.open && endDialog.hasAttribute('data-from-next')) endDialog.close();
    }

    /* The heading above the QR code and the promise of anonymity, in the course's own words when it has them (stored on
       its start page), else in the room's. The beamer says them so wherever it shows them: on the start screen, above a
       question about someone's background and in the presenter's QR dialog. `start` is the start page to read, by
       default that of the course the screen shows (options.course). */
    function startPage() {
      var course = options.course && options.course();
      return (course && course.startPage) || {};
    }
    function ownText(start, field) { return Model.ownLocalized((start || startPage())[field], options.lang(), options.courseLang()); }
    function scanHeading(start) { return ownText(start, 'scanToJoin') || roomText('presenter.scanToJoin'); }
    function anonymousText(start) { return ownText(start, 'anonymousNotice') || roomText('presenter.anonymousNotice'); }

    function questionField(block) { return block.data.question || block.data.statement || block.data.prompt || block.data.title; }
    function questionOf(block) { return loc(questionField(block)); }
    /* The language a question is shown in, and so most likely the language of its answers: long words in them
       are broken where that language breaks them. */
    function questionLang(block) {
      var text = questionField(block);
      var wanted = options.lang();
      if (!text || typeof text !== 'object' || String(text[wanted] || '').trim()) return wanted;
      return String(text[options.courseLang()] || '').trim() ? options.courseLang() : wanted;
    }

    /* Numbers in the language of the slide, with a fixed number of decimals: "4,7" and "3,0" in Dutch and German. */
    function numberText(value, digits) {
      return new Intl.NumberFormat(options.lang() || 'nl', { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 }).format(value);
    }
    /* One way to write a result on every slide: how many people chose it, "12". The length of a bar shows the share;
       percentages are in the Excel export of the results. */
    function countText(n) {
      return numberText(n);
    }

    /* Horizontal bars. The same rows show the choices before the results and the counts after. All bars have one
       colour: a colour says nothing about an answer until the right one is shown. */
    function barRows(entries, className, numbered) {
      var list = el(className === 'xp-rank-list' ? 'ol' : 'div', className);
      // More than four choices fit on one line each.
      if (entries.length > 4) list.classList.add('is-dense');
      // Seven or more stand in two columns when the text of the slide has to get small (academy-slide.css).
      if (entries.length >= MANY) list.classList.add('is-many');
      var rows = entries.map(function (entry, index) {
        var row = el(className === 'xp-rank-list' ? 'li' : 'div', 'xp-bar-row');
        row.dataset.option = entry.id;
        var meta = el('div', 'xp-bar-meta');
        var label = authored('span', 'xp-bar-label', entry.localizedMap || entry.label, entry.localizedMap ? entry.label : undefined);
        if (numbered) label.prepend((index + 1) + '. ');
        var value = el('span', 'xp-bar-val');
        meta.append(label, value);
        var bar = el('progress', 'xp-bar-progress');
        bar.setAttribute('aria-hidden', 'true');
        row.append(meta, bar);
        list.append(row);
        return { entry: entry, row: row, label: label, value: value, bar: bar };
      });
      return {
        node: list,
        rows: rows,
        set: function (item, text, amount, max) {
          item.value.textContent = text;
          item.bar.max = max || 1;
          item.bar.value = amount;
        },
      };
    }

    // Both text and picture choices draw the check in CSS. Give it words only while it is shown.
    function markCorrect(row, correct) {
      if (row.classList.contains('is-correct') === correct) return;
      row.classList.toggle('is-correct', correct);
      var label = row.querySelector('.xp-bar-label, .xped-picture-label');
      if (correct) label.prepend(el('span', 'sr-only xp-correct-text', roomText('presenter.rightAnswer') + ' '));
      else label.querySelector('.xp-correct-text').remove();
    }

    function choicePoll(block) {
      var entries = block.type === 'myth_fact'
        ? root.Xped.i18n.statementChoices(block.data, options.lang(), options.courseLang())
        : (block.data.options || []).map(function (option) {
          return { id: option.id, label: option.label, isCorrect: !!option.isCorrect && block.data.graded !== false };
        });
      var bars = barRows(entries, 'xp-bars');
      var explanation = authored('p', 'xp-live-explanation', block.data.explanation);
      var body = el('div', 'xp-poll-body');
      body.append(bars.node, explanation);
      return {
        node: body,
        update: function (view, agg) {
          var counts = (agg && agg.counts) || {};
          var people = (agg && agg.count) || 0;
          var shown = !!view.session.resultsVisible;
          // After "Toon juiste antwoord" the right answer is the one coloured bar, with a check; the others step back.
          var revealed = shown && !!view.session.revealCorrect && entries.some(function (entry) { return entry.isCorrect; });
          bars.node.classList.toggle('is-revealed', revealed);
          bars.rows.forEach(function (item) {
            var n = counts[item.entry.id] || 0;
            // With several answers allowed, a share of the participants says more than a share of the clicks.
            bars.set(item, shown ? countText(n) : '', shown ? n : 0, people);
            markCorrect(item.row, revealed && item.entry.isCorrect);
          });
          explanation.hidden = !(revealed && explanation.textContent);
        },
      };
    }

    /* Pictures side by side. A check-up shows the answers of the start and of now under each other. */
    function picturePoll(block) {
      var body = el('div', 'xp-poll-body xp-picture-poll');
      if (block.settings && block.settings.allowMultiple) body.append(el('p', 'xp-picture-hint', Model.ui(options.lang(), 'multipleAnswers')));
      var grid = contentBlock(Object.assign({}, block, { type: 'image_cards', data: Object.assign({}, block.data, { title: null }) }));
      grid.querySelectorAll('.xped-picture-card').forEach(function (card) {
        var results = el('div', 'xp-picture-results');
        results.append(bar(block.data.checkupOf ? 'is-start' : ''));
        if (block.data.checkupOf) results.append(bar('is-now'));
        card.append(results);
      });
      function bar(kind) {
        var row = el('div', 'xp-picture-result ' + kind);
        var progress = el('progress', 'xp-bar-progress');
        progress.max = 100;
        progress.setAttribute('aria-hidden', 'true');
        row.append(el('span', 'xp-picture-value'), progress);
        return row;
      }
      var explanation = authored('p', 'xp-live-explanation', block.data.explanation);
      var note = el('p', 'xp-picture-hint');
      body.append(grid, note, explanation);
      // A check-up names the moment of each result: "Begin: 7" and "Nu: 9".
      function moment(kind, count) {
        return kind === 'is-start' ? roomText('presenter.checkupStartCount', { count: count }) : roomText('presenter.checkupNowCount', { count: count });
      }
      return {
        node: body,
        update: function (view, agg) {
          var shown = view.session.resultsVisible;
          var sets = block.data.checkupOf ? { 'is-start': agg && agg.baseline, 'is-now': agg } : { '': agg };
          Object.keys(sets).forEach(function (kind) {
            var set = sets[kind];
            grid.querySelectorAll('.xp-picture-result' + (kind ? '.' + kind : '')).forEach(function (row) {
              var n = (set && set.counts && set.counts[row.closest('.xped-picture-card').dataset.option]) || 0;
              var count = set && set.count ? countText(n) : '–';
              row.querySelector('.xp-picture-value').textContent = !shown ? '' : kind ? moment(kind, count) : count;
              row.querySelector('progress').value = shown && set && set.count ? Math.round(n / set.count * 100) : 0;
            });
          });
          var revealed = !!(shown && view.session.revealCorrect && block.data.graded);
          body.classList.toggle('is-revealed', revealed);
          grid.querySelectorAll('.xped-picture-card').forEach(function (card) {
            var option = (block.data.options || []).find(function (entry) { return entry.id === card.dataset.option; });
            markCorrect(card, !!(revealed && option && option.isCorrect));
          });
          note.textContent = !shown || !block.data.checkupOf ? '' : agg && agg.baseline
            ? roomText('presenter.checkupCounts', { start: agg.baseline.count, now: (agg && agg.count) || 0 }) : roomText('presenter.checkupNoStart');
          note.hidden = !note.textContent;
          explanation.hidden = !(revealed && explanation.textContent);
        },
      };
    }

    /* Background questions: only totals of the group, and only when the presenter asks for them. While people
       answer, the room sees what is asked. The results are as large as those of any other question, so they come
       a page of whole questions at a time, and "Volgende" turns the page as it does for written answers. The
       introduction and the picture are for the phone. */
    function profilePoll(block) {
      var body = el('div', 'xp-poll-body xp-profile-poll');
      var questions = el('div', 'xp-profile-questions');
      var lists = (block.data.questions || []).map(function (question) {
        var box = el('section', 'xp-profile-question');
        box.append(authored('h3', '', question.label));
        var bars = barRows(Model.profileOptions(block.data, question.id), 'xp-bars');
        box.append(bars.node);
        questions.append(box);
        return { id: question.id, bars: bars };
      });
      body.append(questions);
      var pages = pager(questions, 'questions');
      return {
        node: body,
        wall: pages,
        update: function (view, agg) {
          var shown = !!view.session.resultsVisible;
          body.classList.toggle('is-asking', !shown);
          // While people answer, the room sees every question at once; pages are for the results.
          pages.whole = !shown;
          var people = (agg && agg.count) || 0;
          lists.forEach(function (list) {
            var counts = (agg && agg.questions && agg.questions[list.id]) || {};
            list.bars.rows.forEach(function (item) {
              var n = shown ? counts[item.entry.id] || 0 : 0;
              list.bars.set(item, shown ? countText(n) : '', n, people);
            });
          });
        },
      };
    }

    function scalePoll(block) {
      var min = Number(block.data.min != null ? block.data.min : 0);
      var max = Number(block.data.max != null ? block.data.max : 10);
      var body = el('div', 'xp-poll-body');
      var average = el('div', 'xp-scale-avg');
      var grid = el('div', 'xp-scale-bars');
      var columns = [];
      for (var value = min; value <= max; value++) {
        var column = el('div', 'xp-scale-col');
        var count = el('span', 'xp-scale-count');
        var bar = el('progress', 'xp-scale-progress');
        bar.setAttribute('aria-hidden', 'true');
        column.append(count, bar, el('span', 'xp-scale-tick', String(value)));
        grid.append(column);
        columns.push({ value: value, count: count, bar: bar });
      }
      var ends = el('div', 'xp-scale-ends');
      function endpoint(value, field) {
        var label = loc(field).trim();
        var full = Model.scaleEndLabel(value, label);
        var node = authored('span', '', field, label);
        if (full !== label) node.prepend(full.slice(0, full.length - label.length));
        return node;
      }
      ends.append(endpoint(min, block.data.minLabel), endpoint(max, block.data.maxLabel));
      body.append(average, grid, ends);
      return {
        node: body,
        update: function (view, agg) {
          var shown = view.session.resultsVisible;
          var buckets = (agg && agg.buckets) || {};
          var most = Math.max.apply(null, Object.values(buckets).concat([1]));
          average.textContent = shown && agg && agg.average != null
            ? roomText('presenter.groupAverage', { value: numberText(agg.average, 1) }) : '';
          columns.forEach(function (item) {
            var n = shown ? buckets[String(item.value)] || 0 : 0;
            item.count.textContent = n ? countText(n) : '';
            item.bar.max = most;
            item.bar.value = n;
          });
        },
      };
    }

    /* The order of the group: the items by their average place, the first place on top. */
    function rankingPoll(block) {
      var body = el('div', 'xp-poll-body');
      return {
        node: body,
        update: function (view, agg) {
          var shown = !!view.session.resultsVisible;
          var scores = shown ? (agg && agg.scores) || {} : {};
          var people = (agg && agg.count) || 0;
          var items = (block.data.items || []).slice();
          if (shown) items.sort(function (a, b) { return (scores[b.id] || 0) - (scores[a.id] || 0); });
          var bars = barRows(items, 'xp-rank-list', shown);
          var top = Math.max(1, scores[items[0] && items[0].id] || 1);
          bars.rows.forEach(function (item) {
            var n = scores[item.entry.id] || 0;
            var place = averagePlace(n, people, items.length);
            bars.set(item, shown && place ? roomText('presenter.averagePlace', { place: numberText(place, 1) }) : '', n, top);
          });
          body.replaceChildren(bars.node);
        },
      };
    }

    /* Chosen suggestions as bars; the steps people wrote themselves as cards below them. */
    function planPoll(block) {
      var bars = barRows(block.data.suggestions || [], 'xp-bars');
      var ownTitle = el('h3', 'xp-plan-own-title', roomText('presenter.planOwnTitle'));
      var wall = cardWall('steps', block);
      var body = el('div', 'xp-poll-body xp-plan-poll');
      body.append(bars.node, ownTitle, wall.node);
      return {
        node: body,
        wall: wall,
        update: function (view, agg) {
          var shown = !!view.session.resultsVisible;
          var counts = shown ? (agg && agg.counts) || {} : {};
          var people = (agg && agg.count) || 0;
          bars.rows.forEach(function (item) {
            var n = counts[item.entry.id] || 0;
            bars.set(item, shown ? countText(n) : '', n, people);
          });
          var goals = block.data.planVersion !== 2 && shown ? (agg && agg.goals) || [] : [];
          wall.show(goals);
          ownTitle.hidden = !goals.length;
          body.classList.toggle('has-goals', goals.length > 0);
        },
      };
    }

    /* Pages of whole rows of the children of `wall`: the written cards of a question, or its background questions.
       `kind` names what a page holds, for the label beside the title. */
    function pager(wall, kind) {
      // The child each page starts with, and the page shown now.
      var starts = [0];
      var page = 0;
      /* Pages of whole rows that fit the wall, measured with every child in its place. */
      function measure() {
        var kids = Array.from(wall.children);
        kids.forEach(function (kid) { kid.hidden = false; });
        wall.classList.remove('is-collapsed');
        wall.scrollTop = 0;
        var rows = [];
        kids.forEach(function (kid, index) {
          var last = rows[rows.length - 1];
          if (!last || kid.offsetTop > last.top + 1) rows.push(last = { start: index, top: kid.offsetTop, bottom: 0 });
          last.bottom = Math.max(last.bottom, kid.offsetTop + kid.offsetHeight);
        });
        var found = [0];
        var top = rows.length ? rows[0].top : 0;
        rows.forEach(function (row, index) {
          if (index && row.bottom - top > wall.clientHeight + 1) {
            found.push(row.start);
            top = row.top;
          }
        });
        return found;
      }
      function showPage(index) {
        var kids = Array.from(wall.children);
        wall.classList.remove('is-collapsed');
        page = Math.max(0, Math.min(starts.length - 1, index));
        var end = page + 1 < starts.length ? starts[page + 1] : kids.length;
        kids.forEach(function (kid, at) { kid.hidden = at < starts[page] || at >= end; });
      }
      // Only some children in place: none, or the first, which has to fit whatever the number of answers.
      function only(count) {
        Array.from(wall.children).forEach(function (kid, at) { kid.hidden = at >= count; });
        wall.classList.toggle('is-collapsed', !count);
      }
      function range() {
        var count = wall.childElementCount;
        return { from: Math.min(count, starts[page] + 1), to: page + 1 < starts.length ? starts[page + 1] : count, total: count };
      }
      return {
        node: wall,
        measure: measure,
        collapse: function () { only(0); },
        first: function () { only(1); },
        // Whether every child fits as it stands now.
        fits: function () { return wall.scrollHeight <= wall.clientHeight + 1; },
        // A division another screen decided on, as far as these children reach.
        paginate: function (given) {
          var measured = measure();
          var count = wall.childElementCount;
          var usable = Array.isArray(given) && given.length ? given.filter(function (start) { return start < count; }) : null;
          starts = usable && usable[0] === 0 ? usable : measured;
          return starts.slice();
        },
        showPage: showPage,
        pageCount: function () { return starts.length; },
        // The children on the page shown now, counted from 1, and all children.
        range: range,
        // "Antwoorden 7–12 van 30", "Woorden 1–16 van 28" for a word cloud, whose cards are the words people
        // gave, or "Vraag 2 van 4" for background questions.
        label: function () {
          var now = range();
          var one = now.from === now.to;
          if (kind === 'questions') return one ? roomText('presenter.questionsPageOne', { n: now.from, total: now.total }) : roomText('presenter.questionsPage', now);
          if (kind === 'words') return one ? roomText('presenter.wordsPageOne', { n: now.from, total: now.total }) : roomText('presenter.wordsPage', now);
          return one ? roomText('presenter.cardsPageOne', { n: now.from, total: now.total }) : roomText('presenter.cardsPage', now);
        },
      };
    }

    /* Written answers as cards: reflections, own mini-plan steps and the answers of a word cloud. A card stays the
       same element while new answers arrive, so a focused button keeps its focus. "Verberg" takes a card's text off
       the screen of the room until it is shown again. An answer that several people gave says how many. `kind`
       names the layout: 'words' puts a short answer and its buttons on one row, 'steps' stands one card per row.
       A long answer is cut short after a few lines (academy-slide.css), so a page holds more than one row; on the
       beamer "Lees verder" opens it whole. */
    function cardWall(kind, block) {
      var wall = el('div', 'xp-card-wall');
      if (kind) wall.dataset.cards = kind;
      wall.lang = questionLang(block);
      var cards = new Map();
      function card(item) {
        var known = cards.get(item.id);
        if (!known) {
          var note = el('article', 'xp-answer-card');
          note.dataset.outline = outlineOf(item.id);
          var text = el('p');
          var foot = el('div', 'xp-card-foot');
          var count = el('span', 'xp-card-count');
          foot.append(count);
          note.append(text, foot);
          known = { node: note, text: text, foot: foot, count: count, hide: null, read: null, full: '' };
          if (options.onReadCard) {
            var read = known.read = el('button', 'xp-read-card', uiText('presenter.readCard'));
            read.type = 'button';
            read.hidden = true;
            read.addEventListener('click', function () {
              var full = known.full;
              options.onReadCard({
                id: item.id, text: full, question: questionOf(block),
                stillShown: function () {
                  return note.isConnected && !note.hidden && !note.classList.contains('is-hidden') && known.full === full;
                },
              });
            });
            foot.append(read);
          }
          if (options.onHideReflection) {
            var hide = known.hide = el('button', 'xp-hide-card');
            hide.type = 'button';
            hide.addEventListener('click', function () { options.onHideReflection(item.id); });
            foot.append(hide);
          }
          cards.set(item.id, known);
        }
        var many = Number(item.count) > 1 && !item.hidden;
        // A hidden answer is not on the page at all, only a neutral line, so nobody in the room can read it.
        var shown = item.hidden ? roomText('presenter.hiddenCard') : item.text;
        known.full = shown;
        known.node.classList.toggle('is-hidden', !!item.hidden);
        if (known.text.textContent !== shown) known.text.textContent = shown;
        known.count.textContent = many ? roomText('presenter.sameAnswer', { count: item.count }) : '';
        known.count.hidden = !many;
        known.foot.hidden = !many && !known.hide;
        if (known.hide) known.hide.textContent = item.hidden ? uiText('presenter.showCard') : uiText('presenter.hideCard');
        return known.node;
      }
      return Object.assign(pager(wall, kind === 'words' ? 'words' : 'cards'), {
        show: function (items) {
          var wanted = items.map(card);
          var ids = new Set(items.map(function (item) { return item.id; }));
          cards.forEach(function (_, id) { if (!ids.has(id)) cards.delete(id); });
          Array.from(wall.children).forEach(function (child) { if (wanted.indexOf(child) < 0) child.remove(); });
          // Only cards that are out of place move; the others, and a focused button in them, stay put.
          wanted.forEach(function (node, index) {
            if (wall.children[index] !== node) wall.insertBefore(node, wall.children[index] || null);
          });
        },
        /* "Lees verder" on the cards in view whose answer is cut short. Measured without the button, which only
           ever makes room for the text smaller, so a card never switches back and forth. */
        markCut: function () {
          if (!options.onReadCard) return;
          var shown = [];
          cards.forEach(function (known) {
            known.read.hidden = true;
            if (!known.node.hidden && known.node.isConnected) shown.push(known);
          });
          shown.filter(function (known) { return known.text.scrollHeight > known.text.clientHeight + 1; })
            .forEach(function (known) { known.read.hidden = false; });
        },
      });
    }

    /* A question answered in writing: the cards, or what the room is waiting for. */
    function cardPoll(block, itemsOf, waiting, kind) {
      var wall = cardWall(kind, block);
      var empty = el('p', 'xp-live-empty');
      var body = el('div', 'xp-card-poll');
      body.append(empty, wall.node);
      return {
        node: body,
        wall: wall,
        update: function (view, agg) {
          var items = view.session.resultsVisible ? itemsOf(agg) : [];
          empty.textContent = view.session.resultsVisible ? waiting() : roomText('presenter.votingOpen');
          empty.hidden = items.length > 0;
          // Said with a class rather than read from an empty wall: Safari does not notice the first card arrive in
          // a :has(:empty) rule.
          body.classList.toggle('has-cards', items.length > 0);
          wall.show(items);
        },
      };
    }
    function reflectionPoll(block) {
      return cardPoll(block, function (agg) { return (agg && agg.items) || []; }, function () { return roomText('presenter.waitingForAnswers'); });
    }
    function wordPoll(block) {
      return cardPoll(block, wordCards, function () { return roomText('presenter.waitingForWords'); }, 'words');
    }

    /* One scale for a chosen participant or for the whole group, with the same drawing. */
    function balancePoll(block) {
      var Balance = window.XpedBalance;
      var lang = options.lang();
      var words = Balance.wordsOf(block.data, lang, loc);
      var titles = { load: loc(block.data.loadLabel) || words.load, resource: loc(block.data.resourceLabel) || words.resource };
      var box = el('div', 'xp-balance-stage');
      var banner = el('p', 'xp-balance-who');
      var drawing = el('div', 'xp-balance-drawing');
      var foot = el('div', 'xp-balance-foot');
      var legend = el('div', 'xp-balance-legend');
      legend.classList.toggle('is-custom', Balance.categories().length > 0);
      Balance.groupsFor(block.data).forEach(function (group) {
        var item = el('span', 'xp-balance-legend-item');
        item.dataset.group = group;
        item.append(Balance.mark(el('span', 'xb-dot'), group, block.data.otherColor), doc.createTextNode(Balance.groupName(group, words)));
        legend.append(item);
      });
      foot.append(banner, legend);
      box.append(drawing, foot);
      var previous = null;
      var last = null;
      function draw(view, agg) {
        last = { view: view, agg: agg };
        var shown = view.session.resultsVisible;
        var spotlight = !!view.session.spotlightSessionId;
        var answer = view.spotlightAnswer;
        // One participant's answer can be from before scores; sidesOf reads both kinds.
        var sides = !shown ? Balance.sidesOf(block.data, null, loc)
          : spotlight ? Balance.sidesOf(block.data, answer && answer.blockId === block.id ? answer.value : null, loc)
          : Balance.groupSides(block.data, agg, loc);
        var levels = {};
        sides.load.concat(sides.resource).forEach(function (item) { levels[item.key] = [item.score, item.people || 0]; });
        // As wide as the card for the height there is, in the units of the drawing.
        var width = drawing.clientHeight ? Math.round(drawing.clientWidth * Balance.STAGE_HEIGHT / drawing.clientHeight) : 0;
        var state = JSON.stringify([shown, spotlight, view.spotlightNum, levels, sides.loadPoints, sides.resourcePoints, width]);
        if (previous && previous.state === state) return;
        var picture = Balance.figure(sides, { variant: 'stage', width: width, lang: lang, words: words, group: !spotlight, loadLabel: titles.load, resourceLabel: titles.resource,
          colors: block.data.colors, otherColor: block.data.otherColor, from: previous ? previous.tilt : 0, earlier: previous && previous.places });
        drawing.replaceChildren(picture);
        banner.replaceChildren();
        if (shown && spotlight) banner.append(el('span', 'xp-live-dot'), doc.createTextNode(view.spotlightNum
          ? roomText('presenter.spotlightActiveNum', { n: view.spotlightNum }) : roomText('presenter.spotlightActive')));
        else if (shown) banner.append(doc.createTextNode(roomText('presenter.balanceGroup')));
        banner.hidden = !shown;
        previous = { state: state, tilt: Balance.tilt(sides), places: picture.places };
      }
      return {
        node: box,
        update: draw,
        // The drawing takes the shape of its room once the text of the slide has its final size.
        resize: function () { if (last) draw(last.view, last.agg); },
      };
    }

    var RENDERERS = {
      image_choice: picturePoll, profile_form: profilePoll,
      mcq: choicePoll, myth_fact: choicePoll, scale: scalePoll, ranking: rankingPoll, mini_plan: planPoll,
      wordcloud: wordPoll, reflection: reflectionPoll, balance_scale: balancePoll,
    };

    function pollCard(block, question) {
      var card = el('section', 'xp-live-chart-card');
      card.dataset.blockId = block.id;
      card.dataset.poll = block.type;
      var head = el('div', 'xp-live-chart-head');
      if (question) head.append(authored('h2', 'xp-live-question', questionField(block), question));
      // Questions about someone's background carry the promise of the join screen, in the same look.
      if (block.type === 'profile_form') head.append(anonymousLine());
      var count = el('span', 'xp-vote-pill');
      // The count keeps the room of a large count (academy-slide.css), so answers that come in, or the real count
      // that follows a new slide, never move the question or change the size of the slide's text.
      count.dataset.room = roomText('presenter.answersReceived', { count: 999 });
      head.append(count);
      var poll = RENDERERS[block.type](block);
      var status = el('p', 'xp-poll-status');
      card.append(head, poll.node, status);
      // Closed answers are a state the room can see from the back: the lock and the words in a chip.
      var said = '';
      function tell(text, closed) {
        if (said === text + closed) return;
        said = text + closed;
        status.replaceChildren();
        if (closed) status.append(root.XpedElearningIcons.icon('lock', 20), el('span', '', text));
        else status.textContent = text;
        status.classList.toggle('is-closed', closed);
      }
      return {
        id: block.id,
        node: card,
        graded: hasRightAnswer(block) && (block.type === 'myth_fact' || (block.data.options || []).some(function (option) { return option.isCorrect; })),
        wall: poll.wall || null,
        resize: poll.resize || null,
        update: function (view) {
          var agg = view.aggregates[block.id];
          card.classList.toggle('has-results', !!view.session.resultsVisible);
          count.textContent = roomText('presenter.answersReceived', { count: (agg && agg.count) || 0 });
          poll.update(view, agg);
          var closed = !!(view.session.votingLocked || (view.session.revealCorrect && hasRightAnswer(block)));
          tell(closed ? roomText('presenter.votingClosed')
            : view.session.resultsVisible || block.type === 'wordcloud' || block.type === 'reflection' ? '' : roomText('presenter.votingOpen'), closed);
          // Said with a class for the layout: Safari does not update a :has(:empty) rule when the line clears.
          card.classList.toggle('has-status', !!status.textContent);
        },
      };
    }

    function statCard(block) {
      var data = block.data || {};
      var card = el('div', 'xp-stat-card');
      card.dataset.tone = data.tone || 'bio';
      var bar = Blocks.barGraphic('xp-stat-bar', Blocks.percentageOf(data.value) ?? data.percent);
      var value = el('div', 'xp-stat-value', data.value || '');
      window.XpedInline?.shared(value, data, 'value');
      card.append(value, bar);
      if (loc(data.headline)) card.append(authored('h2', 'xp-stat-headline', data.headline));
      if (loc(data.caption)) card.append(authored('p', 'xp-stat-caption', data.caption));
      return card;
    }

    function contentBlock(block, more) {
      var node = Blocks.renderBlock(block, Object.assign({
        lang: options.lang(), defaultLang: options.courseLang(), interactive: false, editable: false,
        assetUrl: options.assetUrl, setMediaSource: options.setMediaSource, answers: {}, onAnswer: function () {},
        combineSources: true,
      }, more));
      // Empty optional blocks and source lists render nothing here.
      if (!node.classList) return null;
      node.classList.add('xp-stage-block');
      return node;
    }

    // "Deelname is anoniem": the lock and one green line, wherever the beamer says it.
    function anonymousLine(start) {
      var notice = el('p', 'xp-anonymous');
      var words = authored('span', 'xp-anonymous-text', (start || startPage()).anonymousNotice, anonymousText(start));
      notice.append(root.XpedElearningIcons.icon('lock', 20), words);
      return notice;
    }

    /* How to join: the promise, the QR code, the address and the code. The start screen says the address beside
       it (joinLine) and leaves it out here, so its QR code can be larger. */
    function joinParts(code, how) {
      var notice = anonymousLine(how && how.start);
      var box = el('div', 'xp-qr-box');
      var qr = root.XpedElearningQR.createSvgElement(joinUrl(code));
      // The code comes with four squares of white around it. Two are enough for a phone to read it, and the
      // squares of the code get the room.
      var whole = Number(String(qr.getAttribute('viewBox') || '').split(' ')[2]);
      if (whole > 8) qr.setAttribute('viewBox', [2, 2, whole - 4, whole - 4].join(' '));
      box.append(qr);
      // The gap after the last character is balanced in CSS, so the code sits in the middle of its box.
      var big = el('div', 'xped-code xp-qr-code-big', formatCode(code));
      big.setAttribute('role', 'img');
      big.setAttribute('aria-label', roomText('presenter.codeSpoken', { code: String(code).split('').join(' ') }));
      if (how && how.address === false) return [notice, box, big];
      return [notice, box, el('p', 'xp-qr-url', joinAddress()), big];
    }
    function joinAddress() { return location.host + '/doe-mee'; }
    /* "Of ga naar xped.academy/doe-mee en vul deze code in.", with the address in bold. The words around the address
       can be the course's own; the address is always the one of this site. In the editor (`edit`) each side of the
       address is written on, and a line without words of its own shows the room's words as hints. `labels` name the
       two sides and the address there (how.labels). */
    function joinLine(start, edit, labels) {
      var line = el('p', 'xp-lobby-join');
      var room = joinLineParts(roomText('presenter.joinLine', { address: JOIN_ADDRESS }));
      var own = ownText(start, 'joinLine');
      var words = own ? joinLineParts(own) : edit ? { before: '', after: '' } : room;
      var before = el('span', 'xp-join-words', words.before);
      var after = el('span', 'xp-join-words', words.after);
      var address = el('strong', '', joinAddress());
      address.translate = false;
      var gaps = [doc.createTextNode(''), doc.createTextNode('')];
      line.append(before, gaps[0], address, gaps[1], after);
      // Whether the two sides show words of their own rather than the room's words as hints.
      var written = !!own;
      // Whether those words are the course's own in its language, shown because the language on screen has none yet.
      var map = (start || startPage()).joinLine;
      if (own && map?._format) {
        var runs = root.XpedInline.runs(map, options.lang(), options.courseLang());
        root.XpedInline.excerpt(before, own, runs);
        // The same word can appear on both sides of the address.
        root.XpedInline.excerpt(after, own, runs, own.lastIndexOf(words.after));
      }
      var borrowed = !!own && !!map && typeof map === 'object' && !String(map[options.lang()] || '').trim();
      function space() {
        var shown = written ? [before.textContent.trim(), after.textContent.trim()] : [room.before, room.after];
        var spaces = joinSpaces(shown[0], shown[1]);
        gaps[0].data = spaces[0];
        gaps[1].data = spaces[1];
      }
      function hints() {
        before.dataset.placeholder = written ? '' : room.before;
        after.dataset.placeholder = written ? '' : room.after;
      }
      space();
      if (!edit) return line;
      /* The line to store, as it reads now after typing in `typedIn`. The first letter typed on one side makes the line
         the course's own: the other side keeps the room's words of this language, which it showed as a hint or, when
         the line showed the words of the course's language, gets them in their place. Both sides empty give the line
         back to the room. The screen always shows what is stored: a typed mark of the address goes from it. */
      function read(typedIn) {
        dropMark(before);
        dropMark(after);
        var typed = !!(before.textContent.trim() || after.textContent.trim());
        if (typed && !written) {
          if (!before.textContent) before.textContent = room.before;
          if (!after.textContent) after.textContent = room.after;
        } else if (typed && borrowed && (typedIn === before || typedIn === after)) {
          var other = typedIn === before ? after : before;
          other.textContent = other === before ? room.before : room.after;
          // It is no longer the other language's text, so it is no longer marked as not translated.
          Model.typedTranslation(other, other.textContent);
        }
        if (typed) borrowed = false;
        written = typed;
        hints();
        space();
        return joinLineText(before.textContent, after.textContent);
      }
      // The two sides, which the editor trims together to the limit of the line.
      read.sides = [before, after];
      edit('joinLine', before, room.before, read);
      edit('joinLine', after, room.after, read);
      builtIn(before);
      builtIn(after);
      hints();
      if (labels) {
        nameField(before, labels.joinBefore);
        nameField(after, labels.joinAfter);
        address.dataset.academyTip = labels.joinAddress;
      }
      return line;
    }
    // In the editor, the room's own words in an empty text show as they will look on the beamer (data-built-in).
    function builtIn(node) { node.dataset.builtIn = ''; }
    // A mark of the address typed on a side of the join line is taken out again; the caret stays at the end of the side.
    function dropMark(side) {
      if (side.textContent.indexOf(JOIN_ADDRESS) < 0) return;
      side.textContent = side.textContent.split(JOIN_ADDRESS).join('');
      if (doc.activeElement !== side) return;
      var range = doc.createRange();
      range.selectNodeContents(side);
      range.collapse(false);
      doc.getSelection().removeAllRanges();
      doc.getSelection().addRange(range);
    }
    // A text written on the screen in the editor is a text field with a name for screen readers.
    function nameField(node, name) {
      node.setAttribute('role', 'textbox');
      node.setAttribute('aria-label', name);
    }

    /* The start screen: what it is about on the left, how to join on the right. The editor shows this same screen
       as a presentation's start page: `how.edit(field, node, placeholder, read)` makes its texts writable there (all
       but the address, the code and the count); an empty text then shows what the beamer shows in its place.
       `read`, when given, says what the field holds after typing in `node`. `how.labels` names the fields that are
       part of a line: the promise, and the words before and after the address (joinBefore, joinAfter, joinAddress). */
    function renderLobby(expedition, session, participantCount, how) {
      previousStation = null;
      var edit = how && how.edit;
      var start = expedition.startPage || {};
      var wrap = el('section', 'xp-lobby');
      var left = el('div', 'xp-lobby-copy');
      var title = authored('h1', 'xp-lobby-title', start.title, loc(start.title) || (edit ? '' : expedition.title));
      left.append(title);
      if (edit) {
        edit('title', title);
        // Without a title of its own the room reads the course's name, so the editor shows that name as it will look.
        if (expedition.title) builtIn(title);
      }
      // Without a subtitle of its own the room reads how to take part; the editor offers that text where the
      // subtitle goes, and keeps it out of the course.
      var invite = roomText('presenter.lobbySubtitle');
      var subtitle = authored('p', 'xp-lobby-sub', start.subtitle, loc(start.subtitle) || (edit ? '' : invite));
      left.append(subtitle);
      if (edit) {
        edit('subtitle', subtitle, invite);
        builtIn(subtitle);
      }
      var labels = edit && how.labels;
      left.append(joinLine(start, edit, labels));
      var hero = start.heroMedia;
      if (hero && ((hero.kind === 'xped' && hero.staticPath) || (hero.kind === 'asset' && hero.assetId))) {
        var art = el('div', 'xp-lobby-art');
        var img = el('img');
        img.alt = '';
        if (hero.kind === 'asset') options.setMediaSource(img, options.assetUrl(hero.assetId));
        else if (!Model.applyXpedImage(img, hero.staticPath, { width: 560 })) img.src = hero.staticPath;
        art.append(img);
        left.append(art);
        readyPictures(art);
      }
      var right = el('div', 'xp-lobby-qr-card');
      var heading = authored('h2', 'xp-qr-heading', start.scanToJoin, edit ? ownText(start, 'scanToJoin') : scanHeading(start));
      right.append(heading);
      if (edit) {
        edit('scanToJoin', heading, roomText('presenter.scanToJoin'));
        builtIn(heading);
      }
      var parts = joinParts(session.code, { address: false, start: start });
      if (edit) {
        var promise = parts[0].querySelector('.xp-anonymous-text');
        promise.textContent = ownText(start, 'anonymousNotice');
        edit('anonymousNotice', promise, roomText('presenter.anonymousNotice'));
        builtIn(promise);
        if (labels) nameField(promise, labels.anonymousNotice);
      }
      right.append.apply(right, parts);
      var live = el('div', 'xp-lobby-live-count');
      var count = el('span', 'xp-lobby-count-text');
      live.append(el('span', 'xp-live-dot'), count);
      right.append(live);
      wrap.append(left, right);
      wrap.updateCount = function (n) { count.textContent = roomText('presenter.participantsJoined', { count: n }); };
      wrap.updateCount(participantCount);
      // The canvas lays the screen out when it shows it, and again for another width: the texts take the largest of
      // the sizes that fits. data-fits says whether even the smallest does.
      // A picture that the texts leave too little room for is left out rather than shown as a thumbnail. Texts measured
      // while their font is still on its way are measured again once it has arrived.
      var awaitingFonts = false;
      wrap.layoutSlide = function () {};
      wrap.refit = function () {
        if (!awaitingFonts && doc.fonts && doc.fonts.status === 'loading') {
          awaitingFonts = true;
          doc.fonts.ready.then(function () {
            awaitingFonts = false;
            if (wrap.isConnected) wrap.refit();
          });
        }
        var art = left.querySelector('.xp-lobby-art');
        var fits = false;
        delete wrap.dataset.art;
        wrap.dataset.fit = LOBBY_SIZES[0];
        if (art && art.offsetHeight < LOBBY_ART) wrap.dataset.art = 'left-out';
        for (var i = 0; i < LOBBY_SIZES.length && !fits; i += 1) {
          wrap.dataset.fit = LOBBY_SIZES[i];
          fits = left.scrollHeight <= left.clientHeight + 1;
        }
        // The card beside them, as high as the texts' column at most, steps down on its own (CARD_SIZES).
        var cardFits = false;
        for (var j = 0; j < CARD_SIZES.length && !cardFits; j += 1) {
          wrap.dataset.card = CARD_SIZES[j];
          cardFits = right.offsetHeight <= left.clientHeight + 1;
        }
        // Which part does not fit, so the editor names the texts to shorten.
        wrap.dataset.copyFits = String(fits);
        wrap.dataset.cardFits = String(cardFits);
        wrap.dataset.fits = String(fits && cardFits);
        return wrap.dataset.fit;
      };
      return wrap;
    }

    /* The closing screen: the room is thanked; the presenter starts the next session or, when the course keeps the
       answers, opens what this one gave. The editor's beamer preview shows the same screen. */
    function renderEnded(how) {
      previousStation = null;
      var wrap = el('section', 'xp-ended');
      wrap.append(el('h1', 'xp-ended-title', roomText('presenter.sessionEndedTitle')));
      wrap.append(el('p', 'xp-ended-sub', roomText('presenter.sessionEndedHelp')));
      var actions = el('div', 'xp-ended-actions');
      var restart = el('button', 'btn primary', uiText('presenter.newSession'));
      restart.type = 'button';
      if (how.onRestart) restart.addEventListener('click', how.onRestart);
      actions.append(restart);
      if (how.resultsUrl) {
        var results = el('a', 'btn', uiText('presenter.openResults'));
        results.href = how.resultsUrl;
        actions.append(results);
      }
      wrap.append(actions);
      wrap.restartButton = restart;
      return wrap;
    }

    /* The pictures a slide shows, each with the address its <img> asks for (elearning-blocks.js), so they can be
       fetched before the slide is shown. */
    function picturesOf(slide) {
      var urls = [];
      function add(media, overrides) {
        var url = Model.resolveMediaUrl(media, overrides || null, options.lang(), options.assetUrl);
        if (url && urls.indexOf(url) < 0) urls.push(url);
      }
      (slide && slide.blocks || []).forEach(function (block) {
        var data = block.data || {};
        if (block.type === 'image') add(data.media, data.mediaOverrides);
        else if (block.type === 'story' || block.type === 'hotspot') add(data.media);
        else if (block.type === 'image_cards' || block.type === 'image_choice') {
          // A choice drawn as a drawing has no picture to fetch.
          (data.options || []).forEach(function (option) { if (!option.svgMarkup) add(option.media); });
        }
      });
      return urls;
    }

    /* Pictures on a slide are always on the screen: they load at once, and are drawn with the slide rather than a
       moment after it. An xPED illustration has its size before its file arrives, so its room is kept. */
    function readyPictures(node) {
      Array.prototype.forEach.call(node.querySelectorAll('img'), function (img) {
        img.loading = 'eager';
        img.decoding = 'sync';
        img.addEventListener('error', function () {
          var target = img.closest('.xped-crop') || img;
          if (!img.alt) { target.remove(); return; }
          var alternative = el('span', 'xp-picture-alt');
          alternative.append(root.XpedElearningIcons.icon('image', 32), el('span', '', img.alt));
          target.replaceWith(alternative);
        }, { once: true });
        var known = !img.hasAttribute('width') && Model.xpedImageSources(img.getAttribute('src') || '');
        if (known) {
          img.width = known.width;
          img.height = known.height;
        }
      });
    }

    // Measure the position among the steps the audience sees. Pages, parts and revealed answers are
    // still the same step. Off-screen measurements never change the previous visible position.
    var previousStation = null;
    function stationLine(slide, header) {
      var bar = Blocks.barGraphic('xp-station-line', 100);
      header.append(bar);
      var fill = bar.firstElementChild;
      return function (animate) {
        var size = slide.stationSize || options.slides?.().filter(function (other) { return other.moduleId === slide.moduleId; }).length || 1;
        var fraction = Math.min(1, ((slide.stepIndex || 0) + 1) / size);
        fill.setAttribute('width', 100 * fraction + '%');
        if (!animate) return;
        var from = previousStation?.id === slide.moduleId ? previousStation.fraction : 0;
        previousStation = { id: slide.moduleId, fraction: fraction };
        if (from !== fraction && fill.animate && !root.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          fill.animate([{ transform: 'scaleX(' + from / fraction + ')' }, { transform: 'scaleX(1)' }],
            { duration: 540, easing: 'cubic-bezier(.22,.7,.25,1)' });
        }
      };
    }

    /* Returns the slide with: parts (how many screens it needs), showPart(i), update(view). */
    function renderSlide(slide, view) {
      var frame = el('article', 'xp-slide');
      frame.dataset.domain = slide.domain || 'general';
      frame.dataset.layout = slide.slideLayout || 'standard';
      frame.dataset.align = slide.titleAlign || 'left';
      frame.dataset.ratio = slide.slideRatio || 'even';
      var blocks = slide.blocks || [];
      var polls = [];
      var seen = view;
      var firstPoll = blocks.find(function (block) { return POLLS.includes(block.type); });
      var question = firstPoll && questionField(firstPoll);
      var titleText = loc(slide.title), questionText = loc(question);
      var texts = headings(titleText, questionText);
      // Whether the first question stands in the title or in its own card: "Vraag groot" sizes the title by it.
      if (firstPoll) frame.dataset.question = texts.question ? 'card' : 'title';

      var header = el('header', 'xp-slide-header');
      if (texts.title) {
        // The first question can take the place of a repeated slide title. Keep its own formatting when it does.
        var source = !texts.question && questionText ? question : slide.title;
        if (titleText === questionText && !root.XpedInline.runs(question, options.lang(), options.courseLang()).length) source = slide.title;
        header.append(authored('h1', 'xp-slide-title', source, texts.title));
      }
      var partLabel = el('span', 'xp-slide-part');
      partLabel.hidden = true;
      header.append(partLabel);
      var updateLine = stationLine(slide, header);
      updateLine(false);
      frame.append(header);

      var content = el('div', 'xp-slide-content');
      var items = [];
      blocks.forEach(function (block) {
        // The three sides of a biopsychosocial block are three screens, one side each, so "Volgende" and a clicker
        // go through them as through the parts of a slide. Its tabs only show which side is on the screen.
        if (block.type === 'bps_triad') {
          TRIAD.forEach(function (side, index) {
            var triad = contentBlock(block, { triadDomain: side });
            if (!triad) return;
            triad.dataset.kind = 'text';
            // The first side keeps the block's id; the others start a screen of their own.
            items.push({ id: index ? block.id + '#' + side : block.id, node: triad, own: index > 0, triad: true });
          });
          return;
        }
        var node;
        if (POLLS.includes(block.type)) {
          var poll = pollCard(block, block === firstPoll ? texts.question : questionOf(block));
          polls.push(poll);
          node = poll.node;
        } else node = block.type === 'stat_highlight' ? statCard(block) : contentBlock(block);
        if (!node) return;
        Blocks.visualMotion(node, block);
        readyPictures(node);
        node.dataset.kind = POLLS.includes(block.type) ? 'poll' : MEDIA.includes(block.type) ? 'media' : 'text';
        if (node.classList.contains('is-freeform-image')) node.dataset.kind = 'free';
        items.push({ id: block.id, node: node, closesOnReveal: hasRightAnswer(block) });
      });
      frame.append(content);

      var sources = el('div', 'xp-stage-sources');
      sources.append(Blocks.renderStepSources(blocks, { lang: options.lang(), defaultLang: options.courseLang() }));
      if (sources.childElementCount) frame.append(sources);

      var free = items.filter(function (item) { return item.node.dataset.kind === 'free'; });
      var flow = items.filter(function (item) { return item.node.dataset.kind !== 'free'; });
      free.forEach(function (item) { frame.append(item.node); });

      function place(shown) {
        var polls = shown.filter(function (item) { return item.node.dataset.kind === 'poll'; });
        // "Vraag groot": the question and its answers take the slide; the rest of the step stands small above them.
        if (frame.dataset.layout === 'poll-focus' && polls.length) {
          var column = el('div', 'xp-slide-column');
          var lead = shown.filter(function (item) { return polls.indexOf(item) < 0; });
          if (lead.length) {
            var strip = el('div', 'xp-focus-lead');
            strip.append.apply(strip, lead.map(function (item) { return item.node; }));
            column.append(strip);
          }
          column.append.apply(column, polls.map(function (item) { return item.node; }));
          content.replaceChildren(column);
          content.dataset.columns = '1';
          frame.dataset.arrange = 'focus';
          return;
        }
        // A question that has the slide or its part to itself takes the room: a larger question and answers.
        // "Vraag groot" goes further, with the question as the heading of the slide.
        if (polls.length && polls.length === shown.length) frame.dataset.arrange = 'solo';
        else delete frame.dataset.arrange;
        var split = frame.dataset.layout === 'hero-split' && shown.length > 1;
        var media = shown.filter(function (item) { return item.node.dataset.kind === 'media'; });
        var other = shown.filter(function (item) { return item.node.dataset.kind !== 'media'; });
        // A picture beside the text. Without pictures the blocks are shared over both columns.
        if (split && (!media.length || !other.length)) {
          media = shown.slice(Math.ceil(shown.length / 2));
          other = shown.slice(0, Math.ceil(shown.length / 2));
        }
        var columns = split ? (shown[0] === media[0] ? [media, other] : [other, media]) : [shown];
        content.replaceChildren.apply(content, columns.map(function (list) {
          var column = el('div', 'xp-slide-column');
          if (split && list === media) column.classList.add('is-media');
          // Text alone reads from the top, right under the title, as on a page. Beside a picture it stays in the middle.
          if (!split && list.every(function (item) { return item.node.dataset.kind === 'text'; })) column.classList.add('is-text');
          column.append.apply(column, list.map(function (item) { return item.node; }));
          return column;
        }));
        content.dataset.columns = String(columns.length);
      }
      // A drawing beside text can end up too small to read. Alone on the slide it gets all the room there is.
      // Only the drawing that is shown counts: the upright version for phones is hidden on the beamer.
      function crowdsDrawing() {
        return Array.from(content.querySelectorAll('svg.xped-custom-svg-art')).some(function (svg) {
          return svg.getClientRects().length > 0 && smallestWords(svg) < READABLE;
        });
      }
      function overflows() {
        return Array.from(content.querySelectorAll('.xp-slide-column, .xp-live-chart-card:not([data-poll="reflection"], [data-poll="wordcloud"]), .xp-poll-body, .xp-picture-poll, .xp-picture-poll > .xp-stage-block, .xped-picture-card'))
          .some(function (box) { return box.scrollHeight > box.clientHeight + 2; }) || cardsCut();
      }
      /* Written cards scroll inside their own card, but the first row stays whole, clear of the fade at the
         lower edge. Cards come with answers, so they never count when the slide is divided into parts. */
      function cardsCut() {
        if (frame.hasAttribute('data-measuring')) return false;
        return Array.from(content.querySelectorAll('.xp-card-wall, .xp-profile-questions')).some(function (wall) {
          // The questions that are asked all stand on the slide at once.
          if (wall.closest('.is-asking')) return wall.scrollHeight > wall.clientHeight + 1;
          var first = wall.firstElementChild;
          return !!first && first.offsetHeight > wall.clientHeight - parseFloat(getComputedStyle(wall).paddingBottom) + 1;
        });
      }
      // Returns the zoom at which these blocks fit, or '' when they do not.
      function fits(shown, zooms) {
        place(shown);
        zoomTo(zooms[0]);
        if (shown.length > 1 && crowdsDrawing()) return '';
        for (var i = 0; i < zooms.length; i++) {
          zoomTo(zooms[i]);
          if (!overflows()) return zooms[i];
        }
        return '';
      }
      /* The size of the text. In the last steps the title gets smaller with it, so a long title does not take
         the room that the choices need (academy-slide.css). */
      function zoomTo(zoom) {
        content.dataset.zoom = zoom;
        frame.dataset.zoom = zoom;
        return zoom;
      }

      var parts = [];
      var part = 0;
      // Start only once the visible part is known. Fitting the slide or opening the results must
      // neither spend a click nor rewind an animation that is already playing.
      var playing = null;
      function enterPart() {
        var visible = parts[part].items.map(function (item) { return item.node.playback; }).filter(Boolean);
        if (playing && playing.length === visible.length && visible.every(function (item, i) { return item === playing[i]; })) return;
        if (playing) playing.forEach(function (item) { item.stop(); });
        playing = visible;
        playing.forEach(function (item) { item.enter(); });
      }
      frame.enterSlide = function () {
        updateLine(true);
        enterPart();
      };
      frame.updateLine = updateLine;
      frame.motionAction = function () {
        if (!playing?.length || root.matchMedia('(prefers-reduced-motion: reduce)').matches) return '';
        if (playing.some(function (item) { return item.pending; })) return 'play';
        return playing.some(function (item) { return item.settings.loop && item.running; }) ? 'stop' : 'replay';
      };
      frame.playMotion = function () {
        var action = frame.motionAction();
        if (action === 'play') playing.find(function (item) { return item.pending; }).play();
        else if (action) playing.forEach(function (item) { if (action === 'stop') item.stop(); else item.play(); });
      };
      /* Statements that turn into their positive counterpart (elearning-blocks.js): "Volgende" and a clicker turn
         them one by one before they go on, and a click on the slide turns any of them. */
      function statementsHere() {
        return parts.length ? parts[part].items.map(function (item) { return item.node.statements; }).filter(Boolean) : [];
      }
      var statements = items.map(function (item) { return item.node.statements; }).filter(Boolean);
      statements.forEach(function (entry) { entry.onTurn = function () { if (frame.onTurn) frame.onTurn(); }; });
      // What the next step forward does on this slide first: '' when it goes on.
      frame.waiting = function () {
        if (frame.motionAction() === 'play') return 'motion';
        return statementsHere().some(function (entry) { return entry.waiting(); }) ? 'statement' : '';
      };
      frame.turnStatement = function () {
        var entry = statementsHere().find(function (other) { return other.waiting(); });
        if (entry) entry.next();
      };
      frame.turnedStatements = function () { return statements.flatMap(function (entry) { return entry.turned(); }); };
      frame.showTurned = function (ids) { statements.forEach(function (entry) { entry.show(ids || []); }); };
      function showPart(index) {
        part = Math.max(0, Math.min(parts.length - 1, index));
        var current = parts[part];
        place(current.items);
        zoomTo(current.zoom);
        frame.dataset.parts = String(parts.length);
        refit();
        showLabel();
        if (playing) enterPart();
      }
      /* The largest text with which this part fits the canvas as wide as it is now. The written answers then
         take as many pages of whole cards as they need, so more answers never make the text smaller. */
      function refit() {
        if (!frame.isConnected || !parts.length || frame.parentElement.classList.contains('is-measuring')) return;
        polls.forEach(function (poll) { poll.update(seen); });
        // The text size is chosen with the first card of each question, so more answers never make it smaller.
        cardWalls().forEach(function (wall) { if (wall.whole) wall.measure(); else wall.first(); });
        // Text that fills less than half of the room, such as one callout or story in a part of its own, is
        // shown larger, as far as it fits. The sides of a biopsychosocial block take one size: the largest at
        // which every side fits, so the text keeps its size from side to side.
        if (parts[part].items.some(function (item) { return item.triad; })) {
          var sizes = parts.filter(function (entry) { return entry.items.some(function (item) { return item.triad; }); })
            .map(function (entry) {
              place(entry.items);
              return Number(textZoom(entry.items, function () { return filled() <= ROOMY; }));
            });
          place(parts[part].items);
          zoomTo(String(Math.min.apply(null, sizes)));
        } else {
          textZoom(parts[part].items, function () { return filled() < SPARSE; });
        }
        showPages();
      }
      /* The size of the text of these blocks as they stand now: the largest of the steps that fits, and for text
         alone, when `roomy` says it leaves room, larger still as far as it fits. */
      function textZoom(items, roomy) {
        var zoom = zoomTo(ZOOMS.concat(LAST_ZOOMS).find(function (step) { zoomTo(step); return !overflows(); }) || LAST_ZOOMS[LAST_ZOOMS.length - 1]);
        if (zoom !== ZOOMS[0] || !items.every(function (item) { return item.node.dataset.kind === 'text'; }) || !roomy()) return zoom;
        return zoomTo(LARGER.find(function (step) { zoomTo(step); return !overflows() && filled() <= ROOMY; }) || ZOOMS[0]);
      }
      // How much of the height of its columns the content of this part takes.
      function filled() {
        return Math.max.apply(null, Array.from(content.children).map(function (column) {
          var first = column.firstElementChild, last = column.lastElementChild;
          if (!first || !column.clientHeight) return 0;
          return (last.offsetTop + last.offsetHeight - first.offsetTop) / column.clientHeight;
        }).concat([0]));
      }

      /* The written answers of this part as one row of pages. Questions whose cards fit together share one page.
         Otherwise the questions take turns: the pages of the first question with cards, then those of the next,
         while the other questions show their question only. A page is known by the card it starts with, counted
         over all cards of the part in that order, so every screen and the server share one list of numbers. */
      var sharedPages = null;
      var pages = [];
      var page = 0;
      function cardWalls() {
        return polls.filter(function (poll) { return poll.wall && poll.node.isConnected; }).map(function (poll) { return poll.wall; });
      }
      function showPages() {
        var walls = cardWalls().filter(function (wall) { return wall.node.childElementCount > 0; });
        pages = [];
        var together = walls.length < 2;
        if (!together && sharedPages) together = sharedPages.length === 1;
        else if (!together) {
          walls.forEach(function (wall) { wall.measure(); });
          together = walls.every(function (wall) { return wall.fits(); });
        }
        if (walls.length === 1 && walls[0].whole) {
          pages.push({ wall: walls[0], page: 0, start: 0 });
        } else if (walls.length === 1) {
          walls[0].paginate(sharedPages).forEach(function (start, index) { pages.push({ wall: walls[0], page: index, start: start }); });
        } else if (together) {
          if (walls.length) pages.push({ wall: null, page: 0, start: 0 });
        } else {
          var offset = 0;
          walls.forEach(function (wall) {
            var count = wall.node.childElementCount;
            walls.forEach(function (other) { if (other !== wall) other.collapse(); });
            // Another screen's division, as far as it falls on this question's cards.
            var given = sharedPages && sharedPages.filter(function (start) { return start >= offset && start < offset + count; })
              .map(function (start) { return start - offset; });
            wall.paginate(given && given.length ? given : null).forEach(function (start, index) {
              pages.push({ wall: wall, page: index, start: offset + start });
            });
            offset += count;
          });
        }
        page = Math.max(0, Math.min(pages.length - 1, Number(seen.session.cardPage) || 0));
        var now = pages[page];
        walls.forEach(function (wall) {
          if (!now || !now.wall || wall.whole) wall.measure();
          else if (wall === now.wall) wall.showPage(now.page);
          else wall.collapse();
        });
        walls.forEach(function (wall) { if (wall.markCut) wall.markCut(); });
        showLabel();
        // A drawing shaped by its room is drawn again for the room the chosen text size and pages leave it.
        polls.forEach(function (poll) { if (poll.resize && poll.node.isConnected) poll.resize(); });
      }
      function paged() { return seen.session.resultsVisible && pages.length > 1; }
      // "Deel 1 van 2" and "Antwoorden 7–12 van 30", in the corner of the title.
      function showLabel() {
        var texts = parts.length > 1 ? [roomText('presenter.partOf', { n: part + 1, total: parts.length })] : [];
        if (paged() && pages[page] && pages[page].wall) texts.push(pages[page].wall.label());
        partLabel.textContent = texts.join(' · ');
        partLabel.hidden = !texts.length;
      }
      /* Runs once the slide is on a canvas, because it measures. */
      function layoutSlide() {
        frame.dataset.measuring = '';
        // A block with screens of its own, such as the three sides of a biopsychosocial block, always takes them.
        var own = flow.some(function (item) { return item.own; });
        var zoom = own ? '' : fits(flow, ZOOMS);
        if (!own && (zoom || flow.length < 2)) parts = [{ items: flow, zoom: zoom || fits(flow, LAST_ZOOMS) || LAST_ZOOMS[LAST_ZOOMS.length - 1] }];
        else {
          parts = [];
          var current = [];
          flow.forEach(function (item) {
            if (current.length && (item.own || !fits(current.concat(item), ZOOMS))) {
              parts.push(current);
              current = [];
            }
            current.push(item);
          });
          parts.push(current);
          parts = parts.map(function (list) {
            return { items: list, zoom: fits(list, ZOOMS.concat(LAST_ZOOMS)) || LAST_ZOOMS[LAST_ZOOMS.length - 1] };
          });
        }
        delete frame.dataset.measuring;
        showPart(part);
      }

      /* Shows the division another screen decided on: the block each part starts with. A division that
         does not fit these blocks, for example of an older version of the slide, leaves this one as it is. */
      function useParts(starts) {
        var list = Array.isArray(starts) ? starts : [];
        var at = list.map(function (id) { return flow.findIndex(function (item) { return item.id === id; }); });
        var valid = at.every(function (place, index) { return place >= 0 && (!index || place > at[index - 1]); });
        if (!valid || (!at.length && flow.length)) return false;
        if (list.join('|') === partStarts().join('|')) return true;
        var given = at.length ? at.map(function (start, index) {
          // Blocks before the first start belong to the first part.
          return flow.slice(index ? start : 0, index + 1 < at.length ? at[index + 1] : flow.length);
        }) : [flow];
        // The text size of each part is chosen again when it is shown.
        parts = given.map(function (items) { return { items: items, zoom: ZOOMS[0] }; });
        showPart(part);
        return true;
      }
      function partStarts() {
        return parts.filter(function (entry) { return entry.items.length; }).map(function (entry) { return entry.items[0].id; });
      }

      frame.layoutSlide = layoutSlide;
      frame.partCount = function () { return Math.max(1, parts.length); };
      // Both controls apply to the whole slide. Written cards, including ones that could arrive
      // while the results are open, require an explicit press of Show results.
      function needsManualResults(block) {
        return block.type === 'reflection' || block.type === 'wordcloud'
          || (block.type === 'mini_plan' && block.data.planVersion !== 2
            && (block.data.allowCustom !== false || seen.aggregates[block.id]?.goals?.length));
      }
      function pollsForNext() {
        if (seen.session.revealCorrect || (!seen.session.resultsVisible && blocks.some(needsManualResults))) return [];
        return polls.filter(function (poll) { return poll.node.isConnected; });
      }
      function hasVotes(poll) {
        var results = seen.aggregates[poll.id];
        return results?.count > 0 || results?.baseline?.count > 0;
      }
      // Only a hidden, apparently empty poll could have missed its first vote since the last update.
      frame.needsVoteCheck = function () {
        if (seen.session.resultsVisible) return false;
        var here = pollsForNext();
        return here.length > 0 && !here.some(hasVotes);
      };
      frame.nextReveal = function () {
        var here = pollsForNext();
        if (!seen.session.resultsVisible && here.some(hasVotes)) return { resultsVisible: true };
        if (!here.some(function (poll) { return poll.graded; })) return null;
        // Revealing the key would also close every graded question still to come on this slide.
        if (parts.slice(part + 1).some(function (later) {
          return later.items.some(function (item) { return item.closesOnReveal; });
        })) return null;
        return { resultsVisible: true, revealCorrect: true };
      };
      // Pages of written answers in the part shown now, while the results are shown.
      frame.pageCount = function () { return paged() ? pages.length : 1; };
      frame.currentPage = function () { return paged() ? page : 0; };
      frame.pageStarts = function () { return pages.length ? pages.map(function (entry) { return entry.start; }) : [0]; };
      frame.hasCards = function () { return pages.length > 0; };
      frame.useCardPages = function (starts) {
        sharedPages = Array.isArray(starts) ? starts : null;
        if (frame.isConnected && parts.length) showPages();
      };
      // The blocks of each screen, for the editor's offer to divide a step that is too full. The screens a block
      // takes of its own accord belong to the screen it starts on.
      frame.partIds = function () {
        return parts.reduce(function (list, entry) {
          var ids = entry.items.filter(function (item) { return !item.own; }).map(function (item) { return item.id; });
          if (list.length && entry.items.length && entry.items[0].own) list[list.length - 1] = list[list.length - 1].concat(ids);
          else list.push(ids);
          return list;
        }, []);
      };
      frame.partStarts = partStarts;
      frame.useParts = useParts;
      frame.currentPart = function () { return part; };
      frame.showPart = showPart;
      frame.refit = refit;
      frame.updatePolls = function (next) {
        seen = next;
        // New answers can make a card taller; it still has to fit.
        if (polls.some(function (poll) { return poll.node.isConnected; })) refit();
        else polls.forEach(function (poll) { poll.update(next); });
      };
      polls.forEach(function (poll) { poll.update(view); });
      return frame;
    }

    return { renderSlide: renderSlide, renderLobby: renderLobby, renderEnded: renderEnded, motionControl: motionControl, nextControl: nextControl,
      joinParts: joinParts, scanHeading: scanHeading, loc: loc, picturesOf: picturesOf, roomText: roomText };
  }

  /* The average place of a ranked item. Every person gives an item n points on the first place, n - 1 on the
     second and so on, so the points of all people tell the average place. */
  function averagePlace(points, people, items) {
    if (!points || !people || !items) return 0;
    return Math.min(items, Math.max(1, items + 1 - points / people));
  }

  /* Speaker notes in parts. A line that starts with a word in capitals and a colon ("DOEL:", "WAT JE ZEGT:")
     starts a part with that word as its lead; other lines belong to the part above them. */
  var NOTE_LEAD = /^([A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ0-9 '’&/-]{1,38}):\s*(.*)$/;
  function noteParts(text, spans) {
    var parts = [];
    // Keep source offsets while folding paragraph breaks. Repeated lines cannot be located by their text.
    for (var match of String(text || '').matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
      var line = match[1];
      var start = match.index;
      var clean = line.trim();
      var lead = NOTE_LEAD.exec(clean);
      var last = parts[parts.length - 1];
      if (!clean) {
        if (last?.text) last.text += '\n';
        continue;
      }
      if (lead || !last?.text) {
        start += line.length - line.trimStart().length;
        line = line.trimStart();
      }
      if (lead || !last) {
        last = { lead: lead ? lead[1].trim() : '', text: '' };
        if (spans) {
          last.leadStart = start;
          last.runs = [];
        }
        parts.push(last);
      }
      if (lead) {
        line = lead[2];
        start += clean.length - line.length;
      } else if (last.text && !last.text.endsWith('\n')) last.text += '\n';
      var shift = last.text.length - start;
      for (var run of spans || []) {
        var from = Math.max(start, run.start);
        var to = Math.min(start + line.length, run.end);
        if (from < to) last.runs.push({ start: from + shift, end: to + shift, style: run.style });
      }
      last.text += line;
    }
    parts.forEach(function (part) {
      part.text = part.text.trimEnd();
      for (var run of part.runs || []) run.end = Math.min(run.end, part.text.length);
    });
    return parts;
  }
  /* Start each slide at the top even if the script repeats. Count updates leave the reading position alone. */
  function showNotes(host, text, session, scroller, spans) {
    var slide = session.code + '-' + session.currentSlideIndex;
    var emphasis = JSON.stringify(spans || []);
    if (host.dataset.slide === slide && host.dataset.notes === text && host.dataset.emphasis === emphasis) return;
    host.dataset.slide = slide;
    host.dataset.notes = text;
    host.dataset.emphasis = emphasis;
    host.replaceChildren.apply(host, noteParts(text, spans).map(function (part) {
      var paragraph = el('p', 'xp-note');
      if (part.lead) {
        var joined = !spans?.length || text[part.leadStart + part.lead.length] === ':';
        var lead = el('strong', 'xp-note-lead', part.lead + (joined ? ':' : ''));
        if (spans?.length) root.XpedInline?.excerpt(lead, text, spans, part.leadStart);
        if (!joined) lead.append(':');
        paragraph.append(lead, part.text ? ' ' : '');
      }
      if (part.text) {
        var body = el('span', '', part.text);
        if (part.runs?.length) root.XpedInline?.draw(body, part.text, part.runs);
        paragraph.append(body);
      }
      return paragraph;
    }));
    host.scrollTop = 0;
    if (scroller) scroller.scrollTop = 0;
  }

  /* Invented results of 24 people, so an author sees in the editor how a slide looks with answers. The numbers
     add up as real ones do. `uiText` gives the invented written answers in the language of the editor. */
  var SAMPLE_PEOPLE = 24;
  var SAMPLE_PATTERN = [11, 6, 4, 2, 1];
  // Counts for one answer per person, in the proportions of the pattern, that add up to `total`.
  function sampleSpread(items, total) {
    var list = items || [];
    var weights = list.map(function (_, index) { return SAMPLE_PATTERN[index] || 1; });
    var sum = weights.reduce(function (a, b) { return a + b; }, 0);
    var counts = weights.map(function (weight) { return Math.floor(total * weight / sum); });
    var left = total - counts.reduce(function (a, b) { return a + b; }, 0);
    // What rounding left over goes to the largest remainders, the first choices first.
    weights.map(function (weight, index) { return { index: index, rest: total * weight / sum - counts[index] }; })
      .sort(function (a, b) { return b.rest - a.rest || a.index - b.index; })
      .slice(0, left).forEach(function (entry) { counts[entry.index] += 1; });
    return Object.fromEntries(list.map(function (item, index) { return [item.id, counts[index]]; }));
  }
  function sampleResults(block, uiText) {
    var data = block.data || {};
    var people = SAMPLE_PEOPLE;
    var written = [uiText('builder.sampleAnswer1'), uiText('builder.sampleAnswer2'), uiText('builder.sampleAnswer3'),
      uiText('builder.sampleAnswer4'), uiText('builder.sampleAnswer5'), uiText('builder.sampleAnswer6')];
    if (block.type === 'mcq' || block.type === 'image_choice') {
      var result = { count: people, counts: sampleSpread(data.options, people) };
      // A check-up shows the start as well: 20 people, who chose the other way round.
      if (data.checkupOf) result.baseline = { count: 20, counts: sampleSpread((data.options || []).slice().reverse(), 20) };
      return result;
    }
    if (block.type === 'myth_fact') return { count: people, counts: { myth: 15, fact: 9 } };
    if (block.type === 'mini_plan') {
      // Each person chooses one or two suggestions, as far as the step allows, so every bar is a share of all people.
      var suggestions = data.suggestions || [];
      var per = Math.max(1, Math.min(2, Number(data.maxSelect) || 3, suggestions.length));
      var firsts = sampleSpread(suggestions, people);
      var chosen = Object.fromEntries(suggestions.map(function (item) { return [item.id, 0]; }));
      suggestions.forEach(function (item, index) {
        for (var k = 0; k < firsts[item.id]; k++) {
          chosen[item.id] += 1;
          if (per > 1) chosen[suggestions[(index + 1) % suggestions.length].id] += 1;
        }
      });
      var goals = data.planVersion === 2 || data.allowCustom === false ? [] : written.slice(0, 2).map(function (text, index) { return { id: 'sample:goal' + index, text: text, hidden: false }; });
      return { count: people, counts: chosen, goals: goals };
    }
    if (block.type === 'ranking') {
      // Each person puts every item in an order; the points are those the server gives (n for the first place).
      var items = (data.items || []).map(function (item) { return item.id; });
      var orders = [[12, items], [6, items.slice(1, 2).concat(items.slice(0, 1), items.slice(2))], [4, items.slice().reverse()], [2, items.slice(2).concat(items.slice(0, 2))]];
      var scores = {};
      orders.forEach(function (entry) {
        entry[1].forEach(function (id, index) { scores[id] = (scores[id] || 0) + entry[0] * (items.length - index); });
      });
      return { count: people, scores: scores };
    }
    if (block.type === 'wordcloud') {
      return { count: people, words: [['begrip', 9], ['stress', 7], ['pijn', 5], ['vertrouwen', 3]].map(function (pair) { return { word: pair[0], count: pair[1] }; }) };
    }
    if (block.type === 'reflection') {
      return { count: written.length, items: written.map(function (text, index) { return { id: 'sample:answer' + index, text: text, hidden: false }; }) };
    }
    if (block.type === 'scale') {
      var min = Number(data.min != null ? data.min : 0), max = Number(data.max != null ? data.max : 10);
      var middle = Math.round((min + max) / 2);
      var buckets = {};
      [[middle, 10], [middle + 1, 7], [middle - 1, 5], [min, 2]].forEach(function (pair) {
        var value = Math.max(min, Math.min(max, pair[0]));
        buckets[value] = (buckets[value] || 0) + pair[1];
      });
      var sum = Object.keys(buckets).reduce(function (total, value) { return total + Number(value) * buckets[value]; }, 0);
      return { count: people, average: Math.round(sum / people * 100) / 100, buckets: buckets };
    }
    if (block.type === 'profile_form') {
      var Model = root.XpedElearningModel;
      return { count: people, questions: Object.fromEntries((data.questions || []).map(function (question) {
        return [question.id, sampleSpread(Model.profileOptions(data, question.id), people)];
      })) };
    }
    return { count: 0 };
  }

  root.XpedSlideView = {
    create: create, mount: mount, headings: headings, controls: controls, lockChange: lockChange, targetControls: targetControls,
    step: step, stepPosition: stepPosition, presenterShortcut: presenterShortcut, duringRefresh: duringRefresh,
    mediaSource: mediaSource, preloader: preloader, formatCode: formatCode, joinUrl: joinUrl, joinLineParts: joinLineParts, joinLineText: joinLineText,
    outlineOf: outlineOf, wordCards: wordCards, WIDTH: WIDTH, HEIGHT: HEIGHT,
    averagePlace: averagePlace, noteParts: noteParts, showNotes: showNotes, sampleResults: sampleResults,
  };
})(window);
