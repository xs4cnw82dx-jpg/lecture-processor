/* Feedback goes only to the course team. The live room, self-paced player and Studio use the same
   controls. Previews supply no submit function, so trying a question never creates a response. */
(function (root) {
  'use strict';

  const { i18n, dom: { el } } = root.Xped;
  const Icons = root.XpedElearningIcons;
  const MAX_FEEDBACK = 2000;
  let serial = 0;

  function words(lang) {
    return key => i18n.has(key, lang) ? i18n.tIn(lang, key) : i18n.t(key);
  }

  function button(classes, label, action) {
    const node = el('button', classes, label);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function notice() {
    const node = el('p', 'ac-notice ac-notice-inline');
    node.hidden = true;
    return node;
  }

  function say(node, text, tone = 'error') {
    node.dataset.tone = tone;
    node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    node.textContent = text;
    node.hidden = false;
  }

  function comment({ lang, submit }) {
    let uiText = words(lang);
    const wrap = el('div', 'el-review-wrap el-no-print ac-step-comment');
    const panel = el('div', 'el-review-panel');
    panel.id = 'ac-step-comment-' + (++serial);
    panel.hidden = true;
    const field = el('textarea', 'xped-textarea');
    field.id = panel.id + '-field';
    field.rows = 3;
    field.maxLength = 1200;
    const label = el('label', 'el-rating-label', uiText('takeHome.commentLabel'));
    label.htmlFor = field.id;
    const toggle = button('xped-btn xped-btn-secondary', uiText('takeHome.commentButton'), () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden) field.focus();
    });
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', panel.id);
    toggle.prepend(Icons.icon('messageCircle', 18));
    toggle.append(Icons.icon('chevronDown', 16));
    const status = notice();
    field.addEventListener('input', () => { status.hidden = true; });
    const send = button('xped-btn xped-btn-primary', uiText('takeHome.sendComment'), async () => {
      const value = field.value.trim();
      if (!value) {
        say(status, uiText('takeHome.commentRequired'));
        field.focus();
        return;
      }
      send.disabled = field.readOnly = true;
      status.hidden = true;
      try {
        await submit?.(value);
        field.value = '';
        say(status, uiText('takeHome.commentSent'), 'success');
      } catch (error) {
        say(status, error.message === 'stepCommentLimit' ? uiText('takeHome.commentLimit') : uiText('takeHome.feedbackFailed'));
      } finally {
        send.disabled = field.readOnly = false;
      }
    });
    const help = el('p', 'ac-feedback-help', uiText('takeHome.feedbackPrivacy'));
    panel.append(label, help, field, send, status);
    wrap.append(toggle, panel);
    // Keep an unsent note in the field itself, including focus and any submission in progress.
    wrap.changeLanguage = language => {
      if (lang === language) return;
      lang = language;
      uiText = words(lang);
      toggle.childNodes[1].textContent = uiText('takeHome.commentButton');
      label.textContent = uiText('takeHome.commentLabel');
      send.textContent = uiText('takeHome.sendComment');
      help.textContent = uiText('takeHome.feedbackPrivacy');
      status.hidden = true;
    };
    return wrap;
  }

  function rating(label, uiText, changed, initial) {
    const group = el('div', 'ac-feedback-rating');
    const row = el('div', 'el-rating-row');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label.textContent);
    for (let score = 1; score <= 5; score++) {
      const choice = button('el-rating-btn', score, () => {
        const selected = choice.getAttribute('aria-pressed') !== 'true';
        for (const other of row.children) {
          const active = selected && other === choice;
          other.classList.toggle('is-selected', active);
          other.setAttribute('aria-pressed', String(active));
        }
        changed(selected ? score : null);
      });
      choice.setAttribute('aria-pressed', String(initial === score));
      choice.classList.toggle('is-selected', initial === score);
      row.append(choice);
    }
    const ends = el('p', 'ac-feedback-ends ac-feedback-help');
    ends.append(el('span', '', uiText('takeHome.feedbackLow')), el('span', '', uiText('takeHome.feedbackHigh')));
    group.append(label, row, ends);
    return group;
  }

  function form({ lang, startPage, loc, submit, sent, onSent, limitText, draft }) {
    const uiText = words(lang);
    const labels = startPage?.feedback || {};
    const own = (key, fallback) => (loc && loc(labels[key])) || fallback;
    const authored = (tag, cls, key, fallback) => {
      const node = el(tag, cls, own(key, fallback));
      root.XpedInline?.paint(node, labels[key], lang);
      return node;
    };
    const card = el('section', 'el-pilot-card ac-feedback el-no-print');
    card.id = 'ac-feedback-' + (++serial);
    const title = authored('h2', '', 'title', uiText('takeHome.feedbackTitle'));
    title.id = card.id + '-title';
    card.setAttribute('aria-labelledby', title.id);
    const content = el('div', 'ac-feedback-body');
    card.append(title, content);
    function thanks() {
      const message = notice();
      say(message, own('thanks', uiText('takeHome.feedbackThanks')), 'success');
      root.XpedInline?.paint(message, labels.thanks, lang);
      content.replaceChildren(message);
    }
    if (sent) {
      thanks();
      return card;
    }
    const scores = { clarity: draft?.clarity ?? null, engagement: draft?.engagement ?? null };
    const error = notice();
    const field = el('textarea', 'xped-textarea');
    field.rows = 3;
    field.value = draft?.comment || '';
    card.draft = () => ({ ...scores, comment: field.value, open: !card.hidden });
    field.id = card.id + '-field';
    const label = authored('label', 'el-rating-label', 'comment', uiText('takeHome.feedbackComment'));
    label.htmlFor = field.id;
    const limit = limitText || uiText('takeHome.feedbackLimit');
    const hint = el('p', 'ac-feedback-help', limit);
    hint.id = card.id + '-hint';
    field.setAttribute('aria-describedby', hint.id);
    const validate = () => {
      // Count code points, as the report does. Keep an overlong paste editable.
      const invalid = field.value.length > 2 * MAX_FEEDBACK || Array.from(field.value).length > MAX_FEEDBACK;
      field.setAttribute('aria-invalid', String(invalid));
      hint.className = invalid ? 'ac-notice ac-notice-inline' : 'ac-feedback-help';
      if (invalid) say(hint, limit);
      else {
        hint.removeAttribute('role');
        delete hint.dataset.tone;
      }
      error.hidden = true;
      return !invalid;
    };
    field.addEventListener('input', validate);
    const choose = key => score => { scores[key] = score; error.hidden = true; };
    const send = button('xped-btn xped-btn-primary el-pilot-submit', uiText('takeHome.sendFeedback'), async () => {
      if (!validate()) { field.focus(); return; }
      if (!scores.clarity && !scores.engagement && !field.value.trim()) {
        say(error, uiText('takeHome.feedbackRequired'));
        field.focus();
        return;
      }
      const controls = card.querySelectorAll('button, textarea');
      controls.forEach(control => { control.disabled = true; });
      try {
        await submit?.({ ...scores, comment: field.value });
        thanks();
        onSent?.();
      } catch (_) {
        controls.forEach(control => { control.disabled = false; });
        say(error, uiText('takeHome.feedbackFailed'));
      }
    });
    const input = el('div', 'ac-feedback-field');
    input.append(label, field, hint);
    content.append(authored('p', 'ac-feedback-intro', 'intro', uiText('takeHome.feedbackIntro')),
      rating(authored('p', 'el-rating-label', 'clarity', uiText('takeHome.feedbackClarity')), uiText, choose('clarity'), scores.clarity),
      rating(authored('p', 'el-rating-label', 'engagement', uiText('takeHome.feedbackEngagement')), uiText, choose('engagement'), scores.engagement),
      input, el('p', 'ac-feedback-help', uiText('takeHome.feedbackPrivacy')), send, error);
    return card;
  }

  // Keep both steps mounted. Back must preserve the text, ratings, gallery and checked cards.
  function attach(cards, actions, options) {
    const uiText = words(options.lang);
    if (options.sent) {
      actions.prepend(form(options).querySelector('[role=status]'));
      return;
    }
    function show(node) {
      if (!node.hasAttribute('tabindex')) node.tabIndex = -1;
      node.focus({ preventScroll: true });
      (node.closest('.ac-feedback') || node).scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    let position = 0;
    const next = el('div', 'ac-feedback-next');
    const panel = form({ ...options, onSent() {
      next.remove();
      back.disabled = false;
      delete panel.draft;
      show(panel.querySelector('[role=status]'));
      options.onSent?.();
    } });
    panel.hidden = true;
    const open = button('xped-btn xped-btn-primary ac-feedback-open', uiText('takeHome.next'), () => {
      position = cards.querySelector('.xs-strip')?.scrollLeft || 0;
      cards.hidden = true;
      panel.hidden = false;
      show(panel.querySelector('h2'));
    });
    open.append(Icons.icon('arrowRight', 18));
    const hint = el('p', 'ac-feedback-help', uiText('takeHome.feedbackHint'));
    hint.id = panel.id + '-next';
    open.setAttribute('aria-describedby', hint.id);
    open.setAttribute('aria-controls', panel.id);
    const skip = button('xped-btn xped-btn-ghost ac-feedback-skip', uiText('takeHome.skip'), () => {
      const title = panel.querySelector('h2');
      title.textContent = uiText('takeHome.done');
      panel.querySelector('.ac-feedback-body').remove();
      next.remove();
      delete panel.draft;
      show(title);
    });
    const back = button('xped-btn xped-btn-secondary ac-feedback-back',
      options.hasCards || cards.querySelector('.xs-panel') ? uiText('takeHome.backToCards') : uiText('takeHome.backToSummary'),
      () => {
        panel.hidden = true;
        cards.hidden = false;
        const strip = cards.querySelector('.xs-strip');
        if (strip) strip.scrollLeft = position;
        show(strip || cards.querySelector('h1') || cards);
      });
    back.prepend(Icons.icon('arrowLeft', 18));
    const submit = panel.querySelector('.el-pilot-submit');
    const choices = el('div', 'ac-feedback-choices');
    submit.before(choices);
    choices.append(submit, skip);
    panel.append(back);
    next.append(open, hint);
    actions.prepend(next);
    cards.after(panel);
    if (options.draft?.open) open.click();
  }

  root.XpedParticipantFeedback = { form, comment, attach };
})(window);
