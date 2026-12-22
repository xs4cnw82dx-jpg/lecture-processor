/* A participant's independent, editable copy. Only a successful unlock renews its lifetime. */
(function (root) {
  'use strict';
  const { el } = root.Xped.dom;
  const balance = root.XpedBalance;
  const translate = lang => root.Xped.i18n.tIn.bind(null, lang);
  const api = '/api/academy/private-balances/';
  const button = (text, primary = false) => {
    const node = el('button', 'xped-btn xped-btn-' + (primary ? 'primary' : 'secondary'), text);
    node.type = 'button';
    return node;
  };

  // Retain the exercise shown on this step even when the presenter has moved on.
  // Local keys link answers to choices without carrying the expedition's identifiers.
  function snapshot(block, answer, title, loc, grant) {
    if (block.settings?.saveToSummary === false) return null;
    const source = block.data;
    const scores = balance.scoresOf(answer);
    const value = { _v: 2, _custom: scores.own.map((item, index) => ({ ...item, id: 'own' + index })) };
    const factors = source.factors.filter(item => !item.hidden).map((item, index) => {
      const id = 'f' + index;
      if (scores.factors[item.id]) value[id] = scores.factors[item.id];
      return { id, label: loc(item.label), category: item.category, domain: item.domain,
        question: loc(item.question), lowLabel: loc(item.lowLabel), highLabel: loc(item.highLabel) };
    });
    const data = { factors, colors: source.colors, otherColor: source.otherColor,
      allowLearnerPersonalize: source.allowLearnerPersonalize !== false, scaleStyle: balance.styleOf(source) };
    for (const key of ['title', 'intro', 'loadLabel', 'resourceLabel', 'overloadTip', 'balancedTip']) data[key] = loc(source[key]);
    for (const key of Object.keys(balance.TEXTS)) if (source[key]) data[key] = loc(source[key]);
    return { title: title || data.title, data, value, grant };
  }

  function encode(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }
  const decode = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const token = bytes => encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const random = size => crypto.getRandomValues(new Uint8Array(size));

  // The random 256-bit secret stays in the URL fragment. The second half of the
  // derived bits authenticates requests. Neither the AES key nor the code is sent.
  async function keys(code, secret) {
    const pin = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({
      name: 'PBKDF2', salt: secret, hash: 'SHA-256', iterations: 600000,
    }, pin, 512);
    const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { key, proof: token(new Uint8Array(bits, 32)) };
  }

  async function encrypt(key, copy) {
    const iv = random(12);
    const data = new TextEncoder().encode(JSON.stringify(copy));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
    const envelope = new Uint8Array(iv.length + ciphertext.byteLength);
    envelope.set(iv);
    envelope.set(new Uint8Array(ciphertext), iv.length);
    return encode(envelope);
  }

  async function decrypt(key, envelope) {
    try {
      const bytes = decode(envelope);
      const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
      const copy = JSON.parse(new TextDecoder().decode(data));
      if (copy.version === 1 && ['nl', 'de'].includes(copy.lang) && Array.isArray(copy.categories)
          && Array.isArray(copy.balances) && copy.balances.length && copy.balances.every(item =>
            Array.isArray(item?.data?.factors) && item.data.factors.every(f => typeof f?.id === 'string') && item.value?._v === 2)) return copy;
    } catch { /* Invalid or incomplete links must never renew a copy. */ }
    throw new Error('invalid');
  }

  async function request(action, body) {
    const data = JSON.stringify(body);
    const response = await fetch(api + action, {
      method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      // The encrypted save request is ASCII. Larger copies exceed the browser's
      // keepalive quota and must still save while the editor is open.
      keepalive: action === 'save' && data.length <= 65536,
      signal: ['save', 'delete', 'read'].includes(action) ? root.AbortSignal?.timeout?.(20000) : undefined,
      headers: { 'Content-Type': 'application/json' }, body: data,
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(response.status === 429 ? 'wait' : result.error);
      error.status = response.status;
      error.retryAfter = result.retryAfter || Number(response.headers.get('Retry-After')) || 60;
      throw error;
    }
    return result;
  }

  function explain(error, lang, uiText) {
    if (error.message === 'wait') {
      const time = new Intl.NumberFormat(lang, { style: 'unit', unit: 'minute', unitDisplay: 'long' })
        .format(Math.ceil(error.retryAfter / 60));
      return uiText('privateScale.wait', { time });
    }
    if (error.message === 'denied') return uiText('privateScale.restart');
    switch (error.message) {
      case 'paused': return uiText('privateScale.paused');
      case 'gone': return uiText('privateScale.gone');
      case 'invalid': return uiText('privateScale.invalid');
      case 'code': return uiText('privateScale.code');
      case 'conflict': return uiText('privateScale.conflict');
      default: return uiText('privateScale.failed');
    }
  }
  function until(lang, expires) {
    const uiText = translate(lang);
    return uiText('privateScale.until', { date: new Date(expires * 1000).toLocaleDateString(lang, { dateStyle: 'long' }) });
  }
  const note = text => el('p', 'xp-private-note', text);
  function message() {
    const status = el('p', 'xp-private-status');
    status.setAttribute('role', 'status');
    return status;
  }

  function pinField(form, caption, uiText) {
    const field = el('div', 'xp-private-field');
    const label = el('label', '', caption);
    const row = el('div', 'xp-private-input');
    const input = el('input');
    // Safari offers to generate an account password even for a text field
    // with -webkit-text-security. Keep the digits local to this field.
    input.type = 'text';
    input.id = 'xp-pin-' + form.querySelectorAll('input').length;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.autocapitalize = 'off';
    input.setAttribute('autocorrect', 'off');
    input.required = true;
    input.inputMode = 'numeric';
    input.minLength = 4;
    input.maxLength = 4;
    label.htmlFor = input.id;
    label.id = input.id + '-label';
    const toggle = el('button', '', uiText('privateScale.show'));
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', input.id);
    toggle.setAttribute('aria-describedby', label.id);
    let visible = false;
    let digits = '';
    const render = () => { input.value = visible ? digits : '•'.repeat(digits.length); };
    // On iOS with a hardware keyboard a keydown immediately after switching
    // fields can arrive without a native edit. Handle these keys once, keeping
    // the same input path as the touch keypad, paste and assistive technology.
    input.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      const digit = /^[0-9]$/.test(event.key);
      if (!digit && event.key !== 'Backspace' && event.key !== 'Delete') return;
      event.preventDefault();
      let start = input.selectionStart, end = input.selectionEnd;
      if (start === end) {
        if (digit && digits.length >= input.maxLength) return;
        if (event.key === 'Backspace') start = Math.max(0, start - 1);
        if (event.key === 'Delete') end = Math.min(digits.length, end + 1);
        if (!digit && start === end) return;
      }
      input.setRangeText(digit ? event.key : '', start, end, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    input.addEventListener('beforeinput', event => {
      if (event.data && /[^0-9]/.test(event.data)) event.preventDefault();
    });
    input.addEventListener('input', () => {
      // After a native edit the caret follows the inserted text. Dots on
      // either side represent the unchanged prefix and suffix of the code.
      const text = input.value;
      const caret = input.selectionStart ?? text.length;
      const left = visible ? 0 : text.slice(0, caret).match(/^•*/)[0].length;
      const right = visible ? 0 : text.length - caret;
      const entered = visible ? text : text.slice(left, caret);
      if (left + right <= digits.length && /^[0-9]*$/.test(entered) && text.length <= 4) {
        digits = digits.slice(0, left) + entered + digits.slice(digits.length - right);
      }
      render();
      const position = Math.min(digits.length, caret);
      input.setSelectionRange(position, position);
    });
    input.oncopy = input.oncut = event => { if (!visible) event.preventDefault(); };
    // A tap on Show can arrive before Safari finishes delivering the last
    // hardware keystroke. Leave the active field and its keyboard in place,
    // including when the participant checks the other code. Tab still moves
    // focus to the button, whose keyboard activation remains native.
    toggle.onmousedown = event => {
      if (event.button === 0 && form.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') {
        event.preventDefault();
      }
    };
    toggle.onclick = () => {
      const { selectionStart, selectionEnd, selectionDirection } = input;
      visible = !visible;
      render();
      if (document.activeElement === input) input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      toggle.textContent = visible ? uiText('privateScale.hide') : uiText('privateScale.show');
    };
    row.append(input, toggle);
    field.append(label, row);
    form.append(field);
    return { input, get value() { return digits; } };
  }

  function codeForm(box, lang, creating, submit) {
    const uiText = translate(lang);
    if (!root.crypto?.subtle) {
      box.append(note(uiText('privateScale.unsupported')));
      return;
    }
    const form = el('form', 'xp-private-stack');
    form.noValidate = true;
    form.autocomplete = 'off';
    const code = pinField(form, creating ? uiText('privateScale.choose') : uiText('privateScale.pin'), uiText);
    const confirmation = creating && pinField(form, uiText('privateScale.repeat'), uiText);
    const error = message();
    error.classList.add('is-error');
    error.id = 'xp-private-code-error';
    for (const field of form.querySelectorAll('input')) {
      field.setAttribute('aria-describedby', error.id);
      field.oninput = () => {
        error.textContent = '';
        code.input.removeAttribute('aria-invalid');
        if (confirmation) confirmation.input.removeAttribute('aria-invalid');
      };
    }
    const caption = creating ? uiText('privateScale.make') : uiText('privateScale.unlock');
    const send = button(caption, true);
    send.type = 'submit';
    form.append(error, send);
    form.onsubmit = async event => {
      event.preventDefault();
      if (send.disabled) return;
      const invalid = [code, confirmation].find(field => field && !/^[0-9]{4}$/.test(field.value));
      if (invalid || (confirmation && code.value !== confirmation.value)) {
        error.textContent = invalid ? uiText('privateScale.digits') : uiText('privateScale.mismatch');
        const field = (invalid || confirmation).input;
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        field.select();
        return;
      }
      error.textContent = '';
      for (const control of form.elements) control.disabled = true;
      send.textContent = uiText('privateScale.busy');
      try {
        await submit(code.value);
      } catch (reason) {
        error.textContent = explain(reason, lang, uiText);
        for (const control of form.elements) control.disabled = false;
        send.textContent = caption;
        if (reason.message === 'code') { code.input.focus(); code.input.select(); }
      }
    };
    box.append(form);
  }

  function attach(buttons, { lang, balances }) {
    const grant = document.body.dataset.balanceGrant || balances.find(item => item.grant)?.grant;
    if (!grant || root.XpedPhonePreview) return;
    const uiText = translate(lang);
    const trigger = button(uiText('privateScale.later'));
    trigger.classList.add('xs-private');
    trigger.append(el('small', '', uiText('privateScale.make')));
    buttons.append(trigger);
    // Keep a newly created link available while this set of cards stays on screen.
    // Do not store it in course progress, exports or device preferences.
    let created;
    trigger.onclick = () => {
      const dialog = el('dialog', 'xp-private-dialog');
      dialog.setAttribute('aria-labelledby', 'xp-private-heading');
      const box = el('div', 'xp-private-stack');
      const title = el('h2', '', uiText('privateScale.make'));
      title.id = 'xp-private-heading';
      title.tabIndex = -1;
      const back = button(uiText('privateScale.back'));
      back.onclick = () => dialog.close();
      dialog.onclose = () => dialog.remove();
      dialog.append(box);
      document.body.append(dialog);

      function ready() {
        title.textContent = uiText('privateScale.ready');
        const link = el('input', 'xp-private-url');
        link.readOnly = true;
        link.value = created.url;
        link.setAttribute('aria-label', uiText('privateScale.link'));
        link.onclick = () => link.select();
        const copy = button(uiText('privateScale.copy'), true);
        copy.prepend(root.XpedElearningIcons.icon('link', 18));
        const status = message();
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(link.value);
            status.textContent = uiText('privateScale.copied');
          } catch {
            link.focus();
            link.select();
            status.textContent = uiText('privateScale.manual');
          }
        };
        const open = el('a', 'xp-private-link', uiText('privateScale.follow'));
        open.href = created.url;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        box.replaceChildren(title, note(uiText('privateScale.keep')), link, copy, status, open, note(until(lang, created.expires)), back);
        const next = trigger.closest('.xl-ended-card, .xped-completion-card')?.querySelector('.ac-feedback-open');
        if (next) {
          const proceed = button(uiText('privateScale.next'));
          proceed.onclick = () => { dialog.close(); next.click(); };
          box.append(proceed);
        }
        if (dialog.open) title.focus();
      }

      if (created) ready();
      else {
        box.append(title, note(uiText('privateScale.info')), note(uiText('privateScale.retention')), note(uiText('privateScale.lost')));
        codeForm(box, lang, true, async code => {
          const secret = random(32);
          const { key, proof } = await keys(code, secret);
          const envelope = await encrypt(key, {
            version: 1, lang,
            categories: balance.categories().map(({ id, name, color }) => ({ id, name, color })),
            balances: balances.map(({ title, data, value }) => ({ title, data, value })),
          });
          if (!dialog.open) return;
          back.disabled = true;
          dialog.oncancel = event => event.preventDefault();
          try {
            const result = await request('create', { grant, proof, envelope });
            const url = new URL('/mijn-weegschaal', location.origin);
            url.searchParams.set('lang', lang);
            url.hash = result.handle + '.' + token(secret);
            created = { url: url.href, expires: result.expires };
            ready();
          } finally {
            back.disabled = false;
            dialog.oncancel = null;
          }
        });
        box.append(back);
      }
      dialog.showModal();
      title.focus();
    };
  }

  // The picker commits scores and complete personal items, never keystrokes.
  // Send as soon as encryption finishes. While a write is in flight, keep
  // only the newest change to send with its predecessor's confirmed revision.
  function saveQueue(auth, revision, report) {
    let pending, failure, unconfirmed;
    let busy = false;
    let disconnected = false;

    // A connection can break after the server commits the change. On retry
    // only accept our exact ciphertext at the next revision. Reading does
    // not renew the link or replace newer edits still waiting on this device.
    async function checkReceipt() {
      const stored = await request('read', auth);
      if (stored.revision !== revision) {
        if (stored.revision !== revision + 1 || stored.envelope !== unconfirmed.value) throw new Error('conflict');
        revision = stored.revision;
        if (pending === unconfirmed) pending = null;
      }
      unconfirmed = null;
    }

    async function write(remove = false) {
      if (busy || (!remove && (!pending || failure))) return;
      busy = true;
      disconnected = false;
      report?.(remove ? 'removing' : 'saving');
      let sending;
      try {
        if (unconfirmed) await checkReceipt();
        if (remove) {
          const result = await request('delete', { ...auth, revision });
          if (!result.deleted) throw new Error('failed');
          pending = null;
        }
        while (pending) {
          const current = pending;
          const envelope = current.value || await current.ready;
          if (current !== pending) continue;
          if (!envelope) throw new Error('failed');
          sending = current;
          const saved = await request('save', { ...auth, revision, envelope });
          if (saved.revision !== revision + 1) throw new Error('failed');
          sending = null;
          revision = saved.revision;
          if (pending === current) pending = null;
        }
        failure = null;
      } catch (reason) {
        if (sending && (!reason.status || reason.status >= 500)) unconfirmed = sending;
        failure = reason;
        disconnected = !remove && reason instanceof TypeError;
      }
      busy = false;
      report?.(failure ? 'error' : remove ? 'removed' : 'saved', failure);
    }

    return {
      get dirty() { return !!pending; },
      get failure() { return failure; },
      queue(seal, retry = false) {
        if (retry && failure?.message === 'conflict') return;
        if (retry || (!pending && failure?.message !== 'conflict')) failure = null;
        if (!retry || !pending?.value) {
          const next = {};
          next.ready = seal().then(value => (next.value = value), () => null);
          pending = next;
        }
        if (busy || failure) return;
        if (retry) { write(); return; }
        report('pending');
        const current = pending;
        current.ready.then(() => { if (pending === current) write(); });
      },
      flush: () => write(),
      reconnect() {
        if (!disconnected) return;
        failure = null;
        write();
      },
      remove: () => write(true),
      // The old request can finish after a lock, but has no way back to
      // the decrypted document, the editor, or a different private link.
      leave() { report = null; write(); },
    };
  }

  // Prepare the selected scale before the tap so the native phone share sheet
  // can open immediately. Never offer an earlier image while redrawing.
  function imageExport(actions, lang) {
    const uiText = translate(lang);
    const summary = root.XpedSummaryCard;
    const save = button(uiText('privateScale.image'), true);
    save.prepend(root.XpedElearningIcons.icon('image', 20));
    const hint = el('p', 'xp-private-image-note');
    hint.setAttribute('role', 'status');
    actions.append(save, hint);
    let timer, version = 0;
    function prepare(item) {
      const current = ++version;
      const { data } = item;
      const text = balance.words(lang);
      save.disabled = true;
      save.onclick = null;
      hint.textContent = '';
      clearTimeout(timer);
      function say(message, tone) {
        if (current !== version || !actions.isConnected) return;
        hint.classList.toggle('is-error', tone === 'warning');
        hint.textContent = message && tone === 'warning' ? uiText('privateScale.imageFailed') : message;
      }
      timer = setTimeout(async () => {
        if (!actions.isConnected) return;
        try {
          const cards = await summary.makeCards({
            lang, title: data.title || item.title || uiText('privateScale.title'),
            titles: { balance: uiText('privateScale.title') },
            balance: {
              sides: balance.sidesOf(data, item.value, label => label),
              titles: { load: data.loadLabel || text.load, resource: data.resourceLabel || text.resource },
              style: balance.styleOf(data), colors: data.colors, otherColor: data.otherColor,
            },
          });
          if (current !== version || !actions.isConnected) return;
          const files = cards.map(card => card.file);
          if (summary.needsZip(files)) say(uiText('takeHome.downloadZip', { n: files.length }));
          save.onclick = () => summary.saveFiles(files, lang, say, save);
        } catch {
          if (current !== version || !actions.isConnected) return;
          say(uiText('privateScale.imageFailed'), 'warning');
          save.onclick = () => prepare(item);
        }
        save.disabled = false;
      }, 180);
    }
    return prepare;
  }

  function revisit(main) {
    // No course player, room, progress or analytics on this page. Discard decrypted
    // state on lock, on a change of link and before the browser caches a page.
    let editor;
    root.addEventListener('beforeunload', event => {
      if (!editor?.dirty) return;
      // Start before the browser suspends JS, even if the participant stays.
      editor.flush();
      event.preventDefault();
      event.returnValue = true;
    });
    document.addEventListener('freeze', () => editor?.flush());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) editor?.flush();
    });
    root.addEventListener('online', () => editor?.reconnect());
    root.addEventListener('pagehide', lock);
    root.addEventListener('hashchange', lock);

    function leave() {
      editor?.leave();
      editor = null;
      balance.setCategories([]);
    }

    function lock() {
      leave();
      const lang = root.Xped.i18n.language;
      const uiText = translate(lang);
      const box = el('section', 'xl-card xp-private-stack');
      box.append(el('h1', 'xl-title', uiText('privateScale.title')));
      main.replaceChildren(box);
      const link = /^#([\w-]{22})\.([\w-]{43})$/.exec(location.hash);
      if (!link) {
        box.append(note(uiText('privateScale.unavailable')));
        return;
      }
      const [, handle, secret] = link;
      box.append(note(uiText('privateScale.unlockHint')));
      codeForm(box, lang, false, async code => {
        const { key, proof } = await keys(code, decode(secret));
        if (!box.isConnected) return;
        const auth = { handle, proof };
        const { envelope, revision } = await request('read', auth);
        const copy = await decrypt(key, envelope);
        if (!box.isConnected) return;
        const opened = await request('open', { ...auth, revision });
        if (box.isConnected) edit(copy, key, auth, opened);
      });
      const forgot = el('details');
      forgot.append(el('summary', '', uiText('privateScale.forgot')), note(uiText('privateScale.lost')));
      box.append(forgot);
    }

    function edit(copy, key, auth, { revision, expires }) {
      const { lang, balances } = copy;
      const uiText = translate(lang);
      const heading = el('section', 'xl-card xp-private-stack');
      heading.append(el('h1', 'xl-title', uiText('privateScale.title')), note(uiText('privateScale.privacy')));
      balance.setCategories(copy.categories);
      const exercise = el('section', 'xl-card xl-question-card');
      const actions = el('div', 'xp-private-stack xp-private-actions');
      const sync = el('div', 'xp-private-sync');
      const status = message();
      const retry = button(uiText('privateScale.retry'));
      sync.append(status, retry);
      const prepareImage = imageExport(actions, lang);
      const close = button(uiText('privateScale.close'));
      const remove = el('button', 'xp-private-remove', uiText('privateScale.remove'));
      remove.type = 'button';
      actions.append(close, note(until(lang, expires)), remove);
      main.replaceChildren(heading, exercise, sync, actions);
      main.focus();
      root.scrollTo(0, 0);
      let closing = false;
      const queue = saveQueue(auth, revision, report);
      const seal = () => encrypt(key, copy);
      const progress = { automatic: uiText('privateScale.automatic'), pending: uiText('privateScale.pending'),
        saving: uiText('privateScale.saving'), saved: uiText('privateScale.saved'), removing: uiText('privateScale.busy') };
      editor = queue;
      report('automatic');

      // Keep using the participant picker itself. Its only callback changes this
      // private in-memory document. Switching exercises never writes to the course.
      function show(item) {
        const { data } = item;
        const fields = el('fieldset', 'xl-fields');
        fields.append(balance.picker({
          data, value: item.value, lang, loc: value => typeof value === 'string' ? value : '',
          own: data.allowLearnerPersonalize,
          onChange(value) {
            item.value = value;
            queue.queue(seal);
            prepareImage(item);
          },
        }));
        exercise.replaceChildren(el('h2', 'xl-question-title', data.title || item.title || uiText('privateScale.title')), fields);
        prepareImage(item);
      }
      if (balances.length > 1) {
        const label = el('label', 'xp-private-field', uiText('privateScale.exercise'));
        const select = el('select');
        balances.forEach((item, index) => {
          select.append(new Option((index + 1) + ' · ' + (item.title || item.data.title || uiText('privateScale.title')), index));
        });
        select.onchange = () => show(balances[select.selectedIndex]);
        label.append(select);
        heading.append(label);
      }
      show(balances[0]);

      function finish() { lock(); main.focus(); }
      close.onclick = () => {
        if (!queue.dirty) { finish(); return; }
        if (queue.failure) {
          if (root.confirm(uiText('privateScale.discard'))) finish();
          return;
        }
        closing = close.disabled = true;
        queue.flush();
      };
      retry.onclick = () => queue.queue(seal, true);
      remove.onclick = () => { if (root.confirm(uiText('privateScale.confirm'))) queue.remove(); };

      function report(state, reason) {
        if (state === 'removed' || reason?.message === 'gone') {
          leave();
          if (state === 'removed') {
            history.replaceState(null, '', location.pathname + location.search);
            main.replaceChildren(el('p', 'xl-card', uiText('privateScale.removed')));
          } else {
            status.classList.add('is-error');
            status.textContent = uiText('privateScale.gone');
            main.replaceChildren(status);
          }
          main.focus();
          return;
        }
        if (state === 'saved' && closing) { finish(); return; }
        if (reason) closing = false;
        const removing = state === 'removing';
        const conflict = reason?.message === 'conflict';
        exercise.inert = heading.inert = removing;
        close.disabled = closing || removing;
        remove.disabled = removing || state === 'saving' || conflict;
        retry.hidden = !reason || !queue.dirty || conflict;
        status.classList.toggle('is-error', !!reason);
        const icon = reason ? 'alertCircle' : state === 'saved' ? 'cloudCheck' : state === 'automatic' ? 'lock' : 'refresh';
        let line = progress[state];
        if (reason) {
          line = reason instanceof TypeError ? uiText('privateScale.connection') : explain(reason, lang, uiText);
          if (queue.dirty) line = uiText('privateScale.unsaved') + ' ' + line;
        }
        status.replaceChildren(root.XpedElearningIcons.icon(icon, 19), el('span', '', line));
      }
    }
    lock();
  }

  root.XpedPrivateBalance = { snapshot, attach };
  const main = document.getElementById('xb-private-main');
  if (main) revisit(main);
})(window);
