(function () {
  'use strict';
  var uiText = typeof window !== 'undefined' && window.Xped && window.Xped.i18n ? window.Xped.i18n.t : function (message) { return message; };
  const byId = id => document.getElementById('acct-' + id);
  const status = byId('status');
  const form = byId('confirmation');
  // Every message is a styled notice; errors are announced at once.
  function say(text, tone) {
    status.textContent = text;
    status.hidden = !text;
    status.dataset.tone = tone || 'info';
    status.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  }
  let auth;
  try { auth = window.Xped.bootstrap.getAuth(); } catch (_) {
    say(uiText('Sign-in is temporarily unavailable. Reload this page to try again.'), 'warning');
    return;
  }
  const api = window.Xped.auth.createAuthClient(auth);
  let busy = false;
  let confirmedUser = null;

  // The Studio administrator can edit each instruction independently. Reset stays a draft
  // until Save and clears the override, including when a drawing targets another language.
  const prompts = byId('prompts');
  const promptsUrl = '/api/academy/drawing-prompts';
  let settingsVersion = 0;
  async function loadPrompts(user) {
    const version = ++settingsVersion;
    prompts.hidden = true;
    prompts.querySelectorAll('textarea').forEach(input => { input.value = ''; });
    if (!user) return;
    try {
      const response = await api.authFetch(promptsUrl);
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!data.editable || version !== settingsVersion) return;
      prompts.querySelectorAll('[data-prompt-kind]').forEach(section => {
        const key = section.dataset.promptKind;
        const standard = window.XpedDrawingColors.basePrompt(window.Xped.i18n.language, key === 'animation');
        const input = section.querySelector('textarea');
        const reset = section.querySelector('[data-reset]');
        const save = section.querySelector('[data-save]');
        const notice = section.querySelector('[role=status]');
        const show = (message, failed) => {
          notice.hidden = !message;
          notice.textContent = message;
          notice.classList.toggle('is-error', !!failed);
        };
        let saved = data.prompts[key] || standard;
        input.value = saved;
        input.disabled = reset.disabled = false;
        section.open = false;
        input.oninput = () => {
          save.disabled = !input.value.trim() || saved === input.value.trim();
          show(!input.value.trim() ? uiText('settings.prompts.empty') : save.disabled ? '' : uiText('settings.prompts.draft'));
        };
        input.oninput();
        reset.onclick = () => {
          input.value = standard;
          input.oninput();
          input.focus();
        };
        save.onclick = async () => {
          const value = input.value.trim();
          if (!value || value === saved || input.disabled || version !== settingsVersion || user !== auth.currentUser) return;
          input.disabled = reset.disabled = save.disabled = true;
          show(uiText('settings.prompts.saving'));
          try {
            const result = await api.authFetch(promptsUrl, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ [key]: value === standard ? null : value }),
            });
            if (!result.ok) throw new Error();
            if (version !== settingsVersion) return;
            input.value = saved = value;
            show(uiText('settings.prompts.saved'));
          } catch (_) {
            if (version === settingsVersion) show(uiText('settings.prompts.error'), true);
          } finally {
            if (version === settingsVersion) {
              input.disabled = reset.disabled = false;
              save.disabled = saved === input.value.trim();
            }
          }
        };
      });
      prompts.hidden = false;
    } catch (_) {
      if (version === settingsVersion) say(uiText('settings.prompts.loadError'), 'warning');
    }
  }

  // Only global controls are available here. Never request a list of private copies.
  const balancesUrl = '/api/academy/private-balances/settings';
  const balances = byId('balances');
  const balanceDialog = byId('balances-dialog');
  const toggleLinks = byId('balances-toggle');
  const deleteCopies = byId('balances-delete');
  const reloadBalances = byId('balances-reload');
  const balanceMessage = byId('balances-message');
  let balanceSession = null;
  let balancePoll;

  function showBalanceMessage(text, failed = false) {
    if (balanceMessage.textContent !== text) balanceMessage.textContent = text;
    balanceMessage.hidden = !text;
    balanceMessage.classList.toggle('is-error', failed);
    reloadBalances.hidden = !failed;
  }

  function pollBalances() {
    window.clearTimeout(balancePoll);
    if (!document.hidden && !balanceDialog.open && balanceSession?.state?.deleting && !balanceSession.busy) {
      balancePoll = window.setTimeout(() => refreshBalances(), 3000);
    }
  }
  document.addEventListener('visibilitychange', pollBalances);
  balanceDialog.addEventListener('close', () => {
    if (!balanceDialog.open) byId('balances-confirm').onclick = null;
    pollBalances();
  });

  async function refreshBalances(action) {
    const session = balanceSession;
    if (!session || session.user !== auth.currentUser || session.busy) return;
    const current = () => session === balanceSession && session.user === auth.currentUser;
    const hadFocus = balances.contains(document.activeElement);
    session.busy = true;
    toggleLinks.disabled = deleteCopies.disabled = reloadBalances.disabled = true;
    const previous = session.state;
    if (action) showBalanceMessage(uiText('settings.privateBalances.saving'));
    try {
      let response = action ? await api.authFetch(balancesUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, revision: previous.revision, confirm: true }),
      }, { retryOn401: false }) : await api.authFetch(balancesUrl);
      if (!current()) return;
      // Another administrator acted first. Read the new state, never replay the action.
      const conflict = action && response.status === 409;
      if (conflict) response = await api.authFetch(balancesUrl);
      if (!current()) return;
      if (response.status === 401 || response.status === 403) {
        say(uiText('settings.privateBalances.denied'), 'warning');
        balances.hidden = true;
        balanceSession = null;
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!current()) return;
      if (typeof data.paused !== 'boolean' || typeof data.deleting !== 'boolean' ||
          !Number.isSafeInteger(data.revision)) throw new Error();
      session.state = data;
      // Avoid announcing the same access state on every cleanup poll.
      if (previous?.paused !== data.paused) {
        byId('balances-state').textContent = data.paused ? uiText('settings.privateBalances.paused') : uiText('settings.privateBalances.active');
        byId('balances-toggle-title').textContent = data.paused ? uiText('settings.privateBalances.resumeTitle') : uiText('settings.privateBalances.pauseTitle');
        byId('balances-toggle-help').textContent = data.paused ? uiText('settings.privateBalances.resumeHelp') : uiText('settings.privateBalances.pauseHelp');
        toggleLinks.textContent = data.paused ? uiText('settings.privateBalances.resume') : uiText('settings.privateBalances.pause');
      }
      byId('balances-actions').hidden = false;
      toggleLinks.disabled = false;
      deleteCopies.disabled = data.deleting;
      if (data.deleting) showBalanceMessage(uiText('settings.privateBalances.deleting'));
      else if (conflict) showBalanceMessage(uiText('settings.privateBalances.conflict'));
      else if (action === 'deleteAll' || previous?.deleting) showBalanceMessage(uiText('settings.privateBalances.deleted'));
      else showBalanceMessage('');
      balances.hidden = false;
    } catch (_) {
      if (!current()) return;
      session.state = null;
      byId('balances-state').textContent = '';
      byId('balances-actions').hidden = true;
      showBalanceMessage(uiText('settings.privateBalances.failed'), true);
      balances.hidden = false;
    } finally {
      if (current()) {
        session.busy = reloadBalances.disabled = false;
        // Disabled buttons lose keyboard focus. Only return it if the user hasn't moved away.
        if (hadFocus && document.activeElement === document.body) {
          (reloadBalances.hidden ? toggleLinks : reloadBalances).focus({ preventScroll: true });
        }
        pollBalances();
      }
    }
  }

  function confirmBalanceAction(action) {
    const session = balanceSession;
    const removing = action === 'deleteAll';
    if (!session?.state || session.user !== auth.currentUser || session.busy || (removing && session.state.deleting)) return;
    window.clearTimeout(balancePoll);
    const confirm = byId('balances-confirm');
    byId('balances-question').textContent = removing ? uiText('settings.privateBalances.deleteQuestion')
      : session.state.paused ? uiText('settings.privateBalances.resumeQuestion') : uiText('settings.privateBalances.pauseQuestion');
    byId('balances-effect').textContent = removing ? uiText('settings.privateBalances.deleteWarning') : byId('balances-toggle-help').textContent;
    confirm.textContent = removing ? uiText('settings.privateBalances.deleteConfirm') : toggleLinks.textContent;
    confirm.className = removing ? 'btn danger' : 'btn primary';
    confirm.onclick = () => {
      if (!balanceDialog.open || session !== balanceSession) return;
      balanceDialog.close();
      refreshBalances(action);
    };
    // Safari doesn't focus a button activated by a tap. Give the dialog a return
    // target for Escape, Cancel and the refresh following a confirmed change.
    (removing ? deleteCopies : toggleLinks).focus({ preventScroll: true });
    balanceDialog.showModal();
  }
  byId('balances-cancel').onclick = () => balanceDialog.close();
  toggleLinks.onclick = () => confirmBalanceAction(balanceSession?.state?.paused ? 'resume' : 'pause');
  deleteCopies.onclick = () => confirmBalanceAction('deleteAll');
  reloadBalances.onclick = () => refreshBalances();

  function checkBalanceAccess() {
    const access = window.Xped.accountAccess;
    const user = auth.currentUser;
    const admin = user && access?.uid === user.uid && access.studioAdmin === true;
    if (admin && balanceSession?.user === user) return;
    window.clearTimeout(balancePoll);
    if (balanceDialog.open) balanceDialog.close();
    balances.hidden = true;
    balanceSession = admin ? { user } : null;
    if (admin) refreshBalances();
  }
  window.addEventListener('academy:account-access', checkBalanceAccess);

  function confirmDeletion(show) {
    confirmedUser = show ? auth.currentUser : null;
    byId('begin').setAttribute('aria-expanded', String(show));
    form.hidden = !show;
    byId('consent').checked = false;
    if (show) byId('consent').focus();
  }

  window.Xped.bootstrap.onAuthStateReady(auth, function (user) {
    loadPrompts(user);
    checkBalanceAccess();
    confirmDeletion(false);
    byId('reauth').hidden = true;
    byId('signin').hidden = Boolean(user);
    byId('controls').hidden = !user;
    byId('identity').textContent = user ? user.email : '';
  });

  async function run(action) {
    if (busy || !auth.currentUser) return;
    busy = true;
    say('');
    const buttons = byId('controls').querySelectorAll('button:not(#acct-prompts button, #acct-balances button)');
    buttons.forEach(button => { button.disabled = true; });
    try { await action(auth.currentUser); } catch (error) {
      say(error.studioMessage || uiText('The request could not be completed. Please try again.'), 'error');
    } finally {
      busy = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  async function checkResponse(response) {
    if (response.ok) return;
    if (response.status === 403 || response.status === 401) byId('reauth').hidden = false;
    const error = new Error();
    error.studioMessage = uiText((await response.json()).error);
    throw error;
  }
  byId('export').addEventListener('click', () => run(async () => {
    const response = await api.authFetch('/api/academy/account/export');
    await checkResponse(response);
    await window.Xped.download.downloadResponseBlob(response, 'xped-academy-account.json');
    say(uiText('Your account download is ready.'), 'success');
  }));
  byId('begin').addEventListener('click', () => confirmDeletion(form.hidden));
  byId('cancel').addEventListener('click', () => { confirmDeletion(false); byId('begin').focus(); });
  byId('reauth').addEventListener('click', () => run(async () => {
    await auth.signOut();
    window.location.assign('/inloggen?next=/instellingen');
  }));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!byId('consent').checked || !confirmedUser || auth.currentUser !== confirmedUser) {
      confirmDeletion(false);
      return;
    }
    run(async user => {
      say(uiText('Transferring course records and removing your account…'));
      let complete = false;
      do {
        if (auth.currentUser !== user) throw new Error('Account changed');
        const response = await api.authFetch('/api/academy/account/delete', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmUid: user.uid })
        }, { retryOn401: false });
        await checkResponse(response);
        const result = await response.json();
        if (typeof result.complete !== 'boolean' || (result.complete ? response.status !== 200 : response.status !== 202)) {
          throw new Error('Unexpected account status');
        }
        complete = result.complete;
        if (!complete) {
          const seconds = Number(response.headers.get('Retry-After'));
          const delay = Number.isFinite(seconds) && seconds >= 1 ? seconds : 1;
          await new Promise(resolve => window.setTimeout(resolve, delay * 1000));
        }
      } while (!complete);
      if (auth.currentUser === user) await auth.signOut();
      say(uiText('Your Studio account has been deleted.'), 'success');
      byId('controls').hidden = true;
      byId('signin').hidden = false;
      status.setAttribute('tabindex', '-1');
      status.focus();
    });
  });
})();
