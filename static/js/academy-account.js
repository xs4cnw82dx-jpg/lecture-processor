(function () {
  'use strict';

  const locale = window.Xped.i18n;
  const uiText = locale.t;
  let preferenceVersion = 0;
  let writing = Promise.resolve();
  let interacted = false;
  document.addEventListener('input', () => { interacted = true; }, { once: true });
  const languageControls = document.querySelectorAll('#academy-language, [data-academy-language]');
  const themeControls = document.querySelectorAll('#academy-theme, [data-academy-theme]');

  function checkControls(controls, key, chosen) {
    controls.forEach(control => {
      if (control.tagName === 'SELECT') control.value = chosen;
      else if (control.type === 'radio') control.checked = control.dataset[key] === chosen;
      else control.setAttribute('aria-pressed', String(control.dataset[key] === chosen));
    });
  }
  checkControls(languageControls, 'academyLanguage', locale.language);
  checkControls(themeControls, 'academyTheme', locale.theme());
  themeControls.forEach(control => {
    control.addEventListener(control.tagName === 'SELECT' || control.type === 'radio' ? 'change' : 'click', () => {
      const next = control.dataset.academyTheme || control.value;
      locale.setTheme(next);
      checkControls(themeControls, 'academyTheme', next);
    });
  });
  async function changeLanguage(next) {
    if (!['nl', 'de'].includes(next)) return;
    const requestVersion = ++preferenceVersion;
    const user = auth && auth.currentUser;
    if (user && user.emailVerified) {
      try {
        const token = await user.getIdToken();
        if (auth.currentUser !== user || requestVersion !== preferenceVersion) return;
        // Queue writes from this tab. Older selections must not arrive after a newer one.
        writing = writing.catch(() => {}).then(() => {
          if (requestVersion !== preferenceVersion || auth.currentUser !== user) return undefined;
          return fetch('/api/academy/preferences', {
          method: 'PUT', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ language: next })
          });
        });
        const response = await writing;
        if (!response) return;
        if (!response.ok) throw new Error('preference_unavailable');
      } catch (_) {
        if (requestVersion === preferenceVersion) {
          checkControls(languageControls, 'academyLanguage', locale.language);
          const ux = window.Xped.ux;
          if (ux) ux.toast(uiText('settings.preferenceFailed'), { type: 'error' });
        }
        return;
      }
    }
    if (requestVersion === preferenceVersion && (!user || auth.currentUser === user)) locale.setLanguage(next);
  }
  languageControls.forEach(control => {
    control.addEventListener(control.tagName === 'SELECT' || control.type === 'radio' ? 'change' : 'click',
      () => changeLanguage(control.dataset.academyLanguage || control.value));
  });
  var button = document.getElementById('academy-signout');
  var bootstrap = window.Xped.bootstrap;
  const authLinks = window.Xped.auth;
  if (authLinks) authLinks.updateSignInLinks();
  if (!bootstrap) return;
  var auth;
  try { auth = bootstrap.getAuth(); } catch (_) { return; }

  var verify = document.getElementById('academy-verify-email');
  if (verify) verify.href = '/inloggen?next=' + encodeURIComponent(window.location.pathname + window.location.search + window.location.hash);
  var settingsToggle = document.getElementById('ac-settings-toggle');
  var accountAvatar = document.getElementById('ac-account-avatar');
  var settingsLabel = document.getElementById('ac-settings-label');
  var popIdentity = document.getElementById('ac-pop-identity');
  var popName = document.getElementById('ac-pop-name');
  var popEmail = document.getElementById('ac-pop-email');
  var defaultSettingsText = settingsLabel ? settingsLabel.textContent : '';
  function updateAccountPill(user) {
    if (!settingsToggle || !accountAvatar || !settingsLabel) return;
    if (!user || settingsToggle.closest('.ac-bar-public')) {
      settingsToggle.classList.remove('ac-has-account');
      settingsToggle.removeAttribute('aria-label');
      accountAvatar.hidden = true;
      accountAvatar.textContent = '';
      settingsLabel.textContent = defaultSettingsText;
      if (popIdentity) popIdentity.hidden = true;
      if (popName) popName.textContent = '';
      if (popEmail) popEmail.textContent = '';
      return;
    }
    const displayName = (user.displayName || '').trim();
    const email = (user.email || '').trim();
    const shortName = displayName ? displayName.split(/\s+/)[0] : (email.split('@')[0] || defaultSettingsText);
    const initials = window.XpedAcademyControls?.initials
      ? window.XpedAcademyControls.initials(displayName, email)
      : (displayName || email.split('@')[0]).split(/[\s.@_-]+/).filter(Boolean).slice(0, 2).map(w => w.charAt(0)).join('').toUpperCase() || '?';
    accountAvatar.textContent = initials;
    accountAvatar.hidden = false;
    settingsLabel.textContent = shortName;
    settingsToggle.setAttribute('aria-label', shortName + ' · ' + defaultSettingsText);
    settingsToggle.classList.add('ac-has-account');
    if (popIdentity && popName && popEmail) {
      popName.textContent = displayName || shortName;
      popEmail.textContent = email;
      popIdentity.hidden = false;
    }
  }
  var actor;
  const checksTeamAccess = !!document.querySelector('#ac-rail[data-ac-check-team]');
  bootstrap.onAuthStateReady(auth, async function (user) {
    window.Xped.sidebar.checkMember(user);
    const nextActor = user?.uid || null;
    if (actor !== undefined && actor !== nextActor) window.Xped.ux.clearToasts();
    window.Xped.accountAccess = null;
    actor = nextActor;
    const requestVersion = ++preferenceVersion;
    updateAccountPill(user);
    if (button) button.hidden = !user;
    if (verify) verify.hidden = !user || user.emailVerified !== false;
    if (!user || !user.emailVerified) return;
    // One check per browser session is enough while the page already uses the saved language.
    const checkedKey = 'xped-language-checked:' + user.uid;
    let languageChecked = false;
    try { languageChecked = sessionStorage.getItem(checkedKey) === locale.language; } catch (_) { /* Check again. */ }
    if (languageChecked && !checksTeamAccess) return;
    try {
      const token = await user.getIdToken();
      const fields = languageChecked ? '?fields=studioAdmin' : '';
      const response = await fetch('/api/academy/preferences' + fields, { headers: { Authorization: 'Bearer ' + token } });
      if (!response.ok) return;
      const data = await response.json();
      if (auth.currentUser !== user || requestVersion !== preferenceVersion) return;
      if (checksTeamAccess && typeof data.studioAdmin === 'boolean') {
        window.Xped.accountAccess = {uid: user.uid, studioAdmin: data.studioAdmin};
        window.dispatchEvent(new Event('academy:account-access'));
      }
      if (languageChecked) return;
      const saved = data.language;
      try { sessionStorage.setItem(checkedKey, saved || locale.language); } catch (_) { /* Optional. */ }
      if (saved && saved !== locale.language && !interacted) locale.setLanguage(saved);
    } catch (_) { /* The language cookie still works while offline. */ }
    finally {
      if (checksTeamAccess && !window.Xped.accountAccess?.studioAdmin) window.Xped.sidebar.clearPreview();
    }
  });
  if (!button) return;
  button.addEventListener('click', async function () {
    button.disabled = true;
    try {
      await auth.signOut();
      window.location.replace('/');
    } catch (_) {
      button.disabled = false;
      window.Xped.ux.toast(uiText('settings.signOutFailed'), { type: 'error' });
    }
  });
})();
