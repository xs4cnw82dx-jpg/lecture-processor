(function () {
  'use strict';

  var frame = document.documentElement;
  var settings = document.getElementById('ac-settings-toggle');
  var panel = document.getElementById('ac-settings-popover');
  var rail = document.getElementById('ac-rail');
  var menu = document.getElementById('ac-nav-toggle');
  var backdrop = document.querySelector('.ac-nav-backdrop');
  var fold = document.getElementById('ac-fold');
  var search = document.getElementById('ac-search');
  var searchTrigger = document.getElementById('ac-search-trigger');
  var compact = window.matchMedia('(max-width: 1023px)');
  var inerted = [];
  // The height fallback keeps [open] until the panel finishes closing.
  // Use its requested direction only while that animation is running.
  document.addEventListener('app:disclosurechange', function (event) {
    if (event.target.matches('details.app-disclosure')) {
      var closing = !event.detail.open && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      event.target.classList.toggle('ac-panel-closing', closing);
    }
  }, true);

  var courseCrumb = document.querySelector('[data-ac-course-name]');
  if (courseCrumb) {
    document.addEventListener('academy:course-title', function (event) {
      courseCrumb.textContent = event.detail || courseCrumb.dataset.default;
    });
  }

  function closeSettings(focusButton) {
    if (!panel || panel.hidden || panel.inert) return;
    window.XpedAcademyControls.setPopover(panel, false);
    settings.setAttribute('aria-expanded', 'false');
    if (focusButton) settings.focus();
  }

  if (settings && panel) {
    settings.addEventListener('click', function () {
      if (!panel.hidden && !panel.inert) { closeSettings(false); return; }
      window.XpedAcademyControls.setPopover(panel, true);
      settings.setAttribute('aria-expanded', 'true');
      requestAnimationFrame(function () { window.XpedAcademyControls?.repositionSegments?.(); });
    });
    document.addEventListener('pointerdown', function (event) {
      if (!panel.contains(event.target) && !settings.contains(event.target)) closeSettings(false);
    });
    document.addEventListener('focusin', function (event) {
      if (!panel.contains(event.target) && !settings.contains(event.target)) closeSettings(false);
    });
  }

  function setDrawer(open, focusTrigger) {
    if (!rail || !menu) return;
    inerted.forEach(function (node) { node.inert = false; });
    inerted = [];
    if (open && compact.matches) {
      closeSettings(false);
      frame.dataset.acDrawer = 'open';
      rail.inert = false;
      rail.setAttribute('role', 'dialog');
      rail.setAttribute('aria-modal', 'true');
      backdrop.hidden = false;
      menu.setAttribute('aria-expanded', 'true');
      rail.querySelector('[data-ac-close-nav]').focus();
      Array.from(document.body.children).forEach(function (node) {
        if (node !== rail && node !== backdrop && !node.inert && !['SCRIPT','LINK','STYLE'].includes(node.tagName)) {
          node.inert = true;
          inerted.push(node);
        }
      });
    } else {
      delete frame.dataset.acDrawer;
      rail.removeAttribute('role');
      rail.removeAttribute('aria-modal');
      rail.inert = compact.matches;
      backdrop.hidden = true;
      menu.setAttribute('aria-expanded', 'false');
      if (focusTrigger) menu.focus();
    }
  }

  function setFolded(value) {
    frame.toggleAttribute('data-ac-folded', value);
    if (!fold) return;
    var title = value ? fold.dataset.expand : fold.dataset.collapse;
    fold.querySelector('span').textContent = title;
    fold.title = title;
    fold.setAttribute('aria-label', title);
    fold.setAttribute('aria-expanded', String(!value));
  }

  if (rail && menu) {
    menu.addEventListener('click', function () { setDrawer(true, false); });
    document.querySelectorAll('[data-ac-close-nav]').forEach(function (button) {
      button.addEventListener('click', function () { setDrawer(false, true); });
    });
    function resetNavigation() {
      frame.removeAttribute('data-ac-fold-motion');
      setDrawer(false, false);
      closeSettings(false);
    }
    rail.addEventListener('transitionend', function (event) {
      if (event.target === rail && event.propertyName === 'width') frame.removeAttribute('data-ac-fold-motion');
    });
    compact.addEventListener('change', resetNavigation);
    setDrawer(false, false);
    window.addEventListener('pageshow', function (event) {
      if (event.persisted) resetNavigation();
    });
  }
  if (fold) {
    setFolded(frame.hasAttribute('data-ac-folded'));
    fold.addEventListener('click', function () {
      var next = !frame.hasAttribute('data-ac-folded');
      frame.setAttribute('data-ac-fold-motion', '');
      setFolded(next);
      try { localStorage.setItem('xped.sidebar.compact', next ? '1' : '0'); }
      catch (_) { /* The preference still applies on this page. */ }
    });
  }

  var input = document.getElementById('ac-jump');
  var destinations = search ? Array.from(search.querySelectorAll('[data-ac-pages] > a')) : [];
  var searchKey = window.Xped.i18n.searchKey;
  // The highlighted option belongs to one open search; a new query or closing clears it.
  function clearActiveOption() {
    search.querySelectorAll('[role="option"][aria-selected="true"]').forEach(function (option) {
      option.setAttribute('aria-selected', 'false');
    });
    input.removeAttribute('aria-activedescendant');
  }
  function filterDestinations() {
    clearActiveOption();
    var query = searchKey(input.value);
    destinations.forEach(function (link) {
      link.hidden = link.hasAttribute('data-ac-unavailable') || !searchKey(link.textContent).includes(query);
    });
    search.querySelector('[data-ac-no-results]').hidden = destinations.some(function (link) { return !link.hidden; });
  }
  function showSearch() {
    if (!search || typeof search.showModal !== 'function' || search.open) return;
    if (document.querySelector('dialog[open]') || frame.dataset.acDrawer === 'open') return;
    closeSettings(false);
    input.value = '';
    filterDestinations();
    search.showModal();
    input.setAttribute('aria-expanded', 'true');
    input.focus();
  }
  if (search) {
    if (searchTrigger) {
      searchTrigger.addEventListener('click', showSearch);
      if (!/Mac|iPhone|iPad/i.test(navigator.platform)) searchTrigger.querySelector('kbd').textContent = 'Ctrl K';
    }
    search.querySelector('[data-ac-close-search]').addEventListener('click', function () { search.close(); });
    search.addEventListener('click', function (event) {
      if (event.target !== search) return;
      var rect = search.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) search.close();
    });
    input.addEventListener('input', filterDestinations);
    search.addEventListener('close', function () {
      input.setAttribute('aria-expanded', 'false');
      clearActiveOption();
    });
    input.addEventListener('keydown', function (event) {
      if (event.isComposing || !['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      var matches = Array.from(search.querySelectorAll('[role="option"]')).filter(function (option) {
        return !option.closest('[hidden]') && !option.hasAttribute('data-ac-unavailable');
      });
      if (!matches.length) return;
      event.preventDefault();
      var current = document.getElementById(input.getAttribute('aria-activedescendant'));
      var index = matches.indexOf(current);
      if (event.key === 'Enter') {
        matches[Math.max(0, index)].click();
        return;
      }
      if (current) current.setAttribute('aria-selected', 'false');
      if (event.key === 'ArrowDown') index = (index + 1) % matches.length;
      else index = index <= 0 ? matches.length - 1 : index - 1;
      var next = matches[index];
      next.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', next.id);
      next.scrollIntoView({block:'nearest'});
    });
  }
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      if (frame.dataset.acDrawer === 'open') { event.preventDefault(); setDrawer(false, true); }
      else closeSettings(true);
    }
    if (event.key === 'Tab' && frame.dataset.acDrawer === 'open' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      // Safari may skip links when tabbing. Move between the available drawer controls directly.
      var links = Array.from(rail.querySelectorAll('a[href],button:enabled')).filter(function (link) {
        return !link.inert && link.getClientRects().length;
      });
      var current = links.indexOf(document.activeElement);
      var next = current + (event.shiftKey ? -1 : 1);
      if (next < 0) next = links.length - 1;
      event.preventDefault();
      (links[next] || links[0]).focus();
    }
    // Autofill can dispatch a keydown without a key.
    if (search && (event.metaKey || event.ctrlKey) && !event.altKey && typeof event.key === 'string' && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (search.open) search.close(); else showSearch();
    }
  });
})();
