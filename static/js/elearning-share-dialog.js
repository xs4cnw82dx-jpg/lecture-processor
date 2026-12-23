/* The sharing dialog of the Lecture Processor e-learning editor: the learner link and its QR code,
   collaborators and translator links. Only the Lecture Processor editor loads this file, before
   elearning-builder.js; in the Academy "Delen" opens the course page, so its editor has no dialog.

   The editor calls XpedElearningShare.init(options) once:
     expeditionId           the course in the editor
     api(url, opts)         the editor's signed-in request; resolves to the JSON answer
     uiText(text, values)   the editor's translation function
     showToast(message, kind) and confirmDialog(title, message, okLabel), which resolves to true or false
     isOwner()              whether the signed-in person owns the course; known once the course loads
     shareWritesDone()      the editor's queue of sharing writes, to wait for before reading
     queueShareWrite(task)  adds a write to that queue and returns the queue
     onShareSaved(share)    the server confirmed new sharing settings for the course
   init returns null when the page has no dialog, and otherwise
     open()                 shows the dialog and loads the current settings
     confirmShare(share)    the editor saved sharing settings itself; an open dialog shows them */
(function (root) {
  'use strict';

  function init(options) {
    var shareDialog = document.getElementById('el-share-dialog');
    if (!shareDialog) return null;
    var expeditionId = options.expeditionId;
    var api = options.api;
    var uiText = options.uiText;
    var showToast = options.showToast;
    var showConfirmDialog = options.confirmDialog;
    var Model = root.XpedElearningModel;
    var QR = root.XpedElearningQR;
    var shareTab = 'learners';
    var shareData = null;

    function setShareTab(nextTab) {
      shareTab = nextTab || 'learners';
      shareDialog.querySelectorAll('.el-share-tab').forEach(function (t) {
        var on = t.getAttribute('data-share-tab') === shareTab;
        t.classList.toggle('is-active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
      });
      shareDialog.querySelectorAll('.el-share-panel').forEach(function (p) {
        p.hidden = p.getAttribute('data-share-panel') !== shareTab;
      });
    }

    function syncShareActiveVisibility(enabled) {
      var activeBox = document.getElementById('el-share-active-box');
      var inactiveCard = document.getElementById('el-share-inactive-card');
      if (activeBox) activeBox.hidden = !enabled;
      if (inactiveCard) inactiveCard.hidden = !!enabled || (savingShare && document.getElementById('el-share-enabled').checked);
    }

    function updateShareUrlAndQr() {
      var share = (shareData && shareData.share) || {};
      var groupInput = document.getElementById('el-share-cohort');
      var invalid = share.collectResponses && !groupInput.validity.valid;
      groupInput.setAttribute('aria-invalid', String(!!invalid));
      document.getElementById('el-share-cohort-error').hidden = !invalid;
      var cohort = share.collectResponses ? groupInput.value : '';
      var url = window.location.origin + Model.learnerPath(share.token || '');
      if (cohort) url += '?cohort=' + encodeURIComponent(cohort);
      if (invalid || !share.token) url = '';
      document.getElementById('el-share-url').value = url;
      document.querySelector('button[commandfor="el-share-url"]').disabled = !url;
      document.getElementById('el-share-qr-download').disabled = !url;
      var openLink = document.getElementById('el-share-open-link');
      openLink.setAttribute('aria-disabled', String(!url));
      if (url) openLink.href = url;
      else openLink.removeAttribute('href');
      var qrHost = document.getElementById('el-share-qr');
      qrHost.closest('.el-qr-box').hidden = !url;
      qrHost.textContent = '';
      if (url) qrHost.appendChild(QR.createSvgElement(url));
      var cohortNote = document.getElementById('el-share-qr-cohort');
      if (cohortNote) {
        cohortNote.hidden = !cohort || !url;
        cohortNote.textContent = cohort ? (uiText('QR includes cohort tag: ') + cohort) : '';
      }
    }

    async function loadShareDialogData() {
      var loadVersion = ++shareLoadVersion;
      var loadingBox = document.getElementById('el-share-loading');
      var loadingMsg = document.getElementById('el-share-loading-msg');
      var retryBtn = document.getElementById('el-share-retry-btn');
      var contentBox = document.getElementById('el-share-content');
      if (loadingBox) loadingBox.hidden = false;
      if (loadingMsg) loadingMsg.textContent = uiText('Loading sharing settings…');
      if (retryBtn) retryBtn.hidden = true;
      if (contentBox) contentBox.hidden = true;

      try {
        await options.shareWritesDone();
        var data = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing');
        if (loadVersion !== shareLoadVersion) return;
        shareData = data;
        applyConfirmedShare(data.share || {});
        var owner = options.isOwner();
        Object.values(shareFields).forEach(function (id) { document.getElementById(id).disabled = !owner; });
        document.getElementById('el-share-rotate-btn').hidden = !owner;
        var resetPanel = document.getElementById('academy-link-reset');
        if (resetPanel) { resetPanel.hidden = !owner; resetPanel.open = false; }
        shareDialog.querySelectorAll('[data-share-tab]:not([data-share-tab="learners"])').forEach(function (tab) { tab.hidden = !owner; });
        document.getElementById('el-share-status').textContent = '';
        document.getElementById('el-share-cohort').oninput = updateShareUrlAndQr;
        renderMembersList(data.members || []);
        renderGrantsList(data.grants || []);
        setShareTab(shareTab);
        if (loadingBox) loadingBox.hidden = true;
        if (contentBox) contentBox.hidden = false;
      } catch (err) {
        if (loadVersion !== shareLoadVersion) return;
        if (loadingMsg) loadingMsg.textContent = err.message || uiText('Could not load sharing settings.');
        if (retryBtn) retryBtn.hidden = false;
      }
    }

    function renderMembersList(members) {
      var host = document.getElementById('el-members-list');
      host.textContent = '';
      if (!members.length) {
        var none = document.createElement('p');
        none.className = 'xped-caption';
        none.textContent = uiText('No collaborators invited yet.');
        host.appendChild(none);
        return;
      }
      members.forEach(function (m) {
        var row = document.createElement('div');
        row.className = 'el-member-row';
        var lbl = document.createElement('span');
        lbl.textContent = m.email + ' · ' + (m.role === 'translate' ? uiText('Translator') : uiText('Co-Editor'));
        var rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'el-btn el-btn-danger el-btn-sm';
        rm.textContent = uiText('Remove');
        rm.setAttribute('aria-label', uiText('Remove collaborator ') + m.email);
        rm.addEventListener('click', async function () {
          var ok = await showConfirmDialog(uiText('Remove collaborator?'), uiText('Remove {email} from this expedition?', {email: m.email}), uiText('Remove'));
          if (!ok) return;
          var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing', {
            method: 'POST',
            body: JSON.stringify({ action: 'remove_member', email: m.email }),
          });
          if (shareDialog.open && document.activeElement === rm) document.getElementById('el-member-email').focus();
          renderMembersList(res.members || []);
          showToast(uiText('Collaborator removed.'));
        });
        row.appendChild(lbl);
        row.appendChild(rm);
        host.appendChild(row);
      });
    }

    function renderGrantsList(grants) {
      var host = document.getElementById('el-grants-list');
      host.textContent = '';
      if (!grants.length) {
        var none = document.createElement('p');
        none.className = 'xped-caption';
        none.textContent = uiText('No active translator links yet.');
        host.appendChild(none);
        return;
      }
      grants.forEach(function (g) {
        var row = document.createElement('div');
        row.className = 'el-member-row';
        var url = window.location.origin + (g.urlPath || window.ElearningHost.translatorPath(g.token || ''));
        var grantName = (g.label || uiText('Translator')) + ' (' + String(g.targetLanguage || 'de').toUpperCase() + ')';
        var inp = document.createElement('input');
        inp.type = 'text';
        inp.readOnly = true;
        inp.id = 'grant-url-' + g.id;
        inp.value = url;
        inp.setAttribute('aria-label', uiText('Link for ') + grantName);
        inp.classList.add('el-grant-url');
        var lbl = document.createElement('span');
        lbl.textContent = grantName;

        // UX-085: Named Copy Link button per translator grant
        var cpWrap = document.createElement('span');
        cpWrap.className = 'el-copy-wrap';
        var cpBtn = document.createElement('button');
        cpBtn.type = 'button';
        cpBtn.className = 'el-btn el-btn-sm el-copy-btn';
        cpBtn.setAttribute('command', '--copy');
        cpBtn.setAttribute('commandfor', inp.id);
        cpBtn.setAttribute('aria-label', uiText('Copy translator link for ') + grantName);
        cpBtn.textContent = uiText('Copy link');
        var cpTip = document.createElement('span');
        cpTip.className = 'el-copy-tip';
        cpTip.setAttribute('role', 'status');
        cpWrap.append(cpBtn, cpTip);

        // UX-086: Scoped confirmation before revoking grant
        var rev = document.createElement('button');
        rev.type = 'button';
        rev.className = 'el-btn el-btn-danger el-btn-sm';
        rev.textContent = uiText('Revoke');
        rev.setAttribute('aria-label', uiText('Revoke translator link for ') + grantName);
        rev.addEventListener('click', async function () {
          var ok = await showConfirmDialog(
            uiText('Revoke translator link?'),
            uiText('Revoke "') + grantName + uiText('"? Anyone using that link will immediately lose access.'),
            uiText('Revoke link')
          );
          if (!ok) return;
          api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing', {
            method: 'POST', body: JSON.stringify({ action: 'revoke_grant', grantId: g.id }),
          }).then(loadShareDialogData).catch(function (err) { showToast(err.message, 'error'); });
        });
        row.append(lbl, inp, cpWrap, rev);
        host.appendChild(row);
      });
    }

    shareDialog.querySelectorAll('.el-share-tab').forEach(function (t) {
      t.addEventListener('click', function () { setShareTab(t.dataset.shareTab); });
      t.addEventListener('keydown', function (event) {
        var tabs = Array.from(shareDialog.querySelectorAll('[data-share-tab]:not([hidden])'));
        var index = tabs.indexOf(t);
        var positions = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
        if (!Object.hasOwn(positions, event.key)) return;
        event.preventDefault();
        var next = tabs[(positions[event.key] + tabs.length) % tabs.length];
        setShareTab(next.dataset.shareTab);
        next.focus();
      });
    });
    var shareRetryBtn = document.getElementById('el-share-retry-btn');
    if (shareRetryBtn) shareRetryBtn.addEventListener('click', loadShareDialogData);

    // UX-082: Serialize share toggle writes and roll back checkbox state on error
    var shareFields = {
      enabled: 'el-share-enabled',
      collectResponses: 'el-share-collect-responses',
      showPeerResults: 'el-share-peer-results',
      collectPilotFeedback: 'el-share-pilot-feedback',
      allowStepComments: 'el-share-step-comments',
    };
    var savingShare = 0;
    var shareLoadVersion = 0;

    function applyConfirmedShare(share) {
      Object.keys(shareFields).forEach(function (key) {
        document.getElementById(shareFields[key]).checked = !!share[key];
      });
      document.getElementById('el-share-cohort-field').hidden = !share.collectResponses;
      document.getElementById('el-share-pilot-options').hidden = !share.collectResponses;
      syncShareActiveVisibility(!!share.enabled);
      updateShareUrlAndQr();
    }

    function savePublicShareSettings(change) {
      if (!options.isOwner() || !shareData) return;
      var status = document.getElementById('el-share-status');
      savingShare++;
      status.textContent = uiText('Saving sharing settings…');
      var intended = document.getElementById('el-share-enabled').checked;
      syncShareActiveVisibility(intended && shareData.share.enabled);
      return options.queueShareWrite(async function () {
        try {
          var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing', {
            method: 'POST', body: JSON.stringify(Object.assign({ action: 'update_public' }, change)),
          });
          shareData.share = res.share;
          options.onShareSaved(res.share);
          if (savingShare === 1) status.textContent = uiText('Sharing settings saved.');
        } catch (err) {
          status.textContent = err.message || uiText('Could not save sharing settings.');
        } finally {
          if (--savingShare === 0) applyConfirmedShare(shareData.share);
        }
      });
    }

    Object.keys(shareFields).forEach(function (key) {
      document.getElementById(shareFields[key]).addEventListener('change', function () {
        savePublicShareSettings({ [key]: this.checked });
      });
    });

    document.getElementById('el-share-rotate-btn').addEventListener('click', async function () {
      var ok = await showConfirmDialog(
        uiText('Reset public share URL?'),
        uiText('Generate a brand-new share URL? The previous link and printed QR codes will stop working.'),
        uiText('Reset link')
      );
      if (ok) savePublicShareSettings({ rotateToken: true });
    });
    document.getElementById('el-share-qr-download').addEventListener('click', function () {
      var svg = document.querySelector('#el-share-qr svg');
      if (!svg) return;
      var cohortTag = document.getElementById('el-share-cohort').value.trim().replace(/[^a-zA-Z0-9_.-]+/g, '-');
      var blob = new Blob([svg.outerHTML], { type: 'image/svg+xml' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'xpeditie-pijn-qr' + (cohortTag ? ('-' + cohortTag) : '') + '.svg';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    });
    document.getElementById('el-add-member-btn').addEventListener('click', async function () {
      var email = document.getElementById('el-member-email').value.trim();
      var role = document.getElementById('el-member-role').value;
      if (!email) return;
      try {
        var res = await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing', {
          method: 'POST',
          body: JSON.stringify({ action: 'add_member', email: email, role: role }),
        });
        document.getElementById('el-member-email').value = '';
        renderMembersList(res.members || []);
        showToast(uiText('Collaborator added!'));
      } catch (err) { showToast(err.message, 'error'); }
    });
    document.getElementById('el-create-grant-btn').addEventListener('click', async function () {
      var lang = document.getElementById('el-grant-lang').value;
      var label = document.getElementById('el-grant-label').value.trim() || uiText('{language} translator', {language: lang.toUpperCase()});
      try {
        await api('/api/elearning/expeditions/' + encodeURIComponent(expeditionId) + '/sharing', {
          method: 'POST',
          body: JSON.stringify({ action: 'create_grant', role: 'translate', targetLanguage: lang, label: label }),
        });
        document.getElementById('el-grant-label').value = '';
        showToast(uiText('Translator link created!'));
        loadShareDialogData();
      } catch (err) { showToast(err.message, 'error'); }
    });
    shareDialog.addEventListener('close', function () { shareDialog.returnValue = ''; });

    return {
      open: function () {
        // UX-084: Show dialog shell immediately so clicks never feel unresponsive
        if (!shareDialog.open) {
          setShareTab('learners');
          root.ElearningHost.ux.showNativeDialog(shareDialog);
        }
        loadShareDialogData();
      },
      confirmShare: function (share) {
        if (!shareData) return;
        shareData.share = share;
        applyConfirmedShare(share);
      },
    };
  }

  root.XpedElearningShare = { init: init };
})(window);
