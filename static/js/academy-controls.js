(function (root) {
  'use strict';

  const doc = document;
  const studio = doc.documentElement.dataset.product === 'academy';
  // Comfort and preview controls are radio groups. Filters and tabs keep their own keyboard behaviour.
  const segmentSelector = '.el-text-scale-group, .el-theme-toggle-group, .el-vp-switch';
  const trackSelector = segmentSelector + ', .el-mode-tabs, .ac-choice, .ao-pills, .ac-segments';
  const optionSelector = 'select:not([multiple]):not([size]):not([data-app-select]):not([hidden])';

  // Keep the panel painted during dismissal, but take it out of the tab order immediately.
  const popoverMotions = new WeakMap();
  function setPopover(target, open) {
    const details = target.tagName === 'DETAILS';
    const panel = details ? target.querySelector(':scope > :not(summary)') : target;
    const visible = details ? target.open : !panel.hidden;
    if (open === (visible && !panel.inert)) return false;
    const show = value => {
      if (details) target.open = value;
      else panel.hidden = !value;
    };
    if (details) target.querySelector('summary').setAttribute('aria-expanded', String(open));
    if (open) show(true);
    panel.inert = !open;
    const previous = popoverMotions.get(panel);
    const style = getComputedStyle(panel);
    const collapsed = { opacity: 0, transform: 'translateY(-6px) scale(.97)' };
    const expanded = { opacity: 1, transform: 'none' };
    // A quick second press continues from what is currently on screen.
    const from = previous ? { opacity: style.opacity, transform: style.transform } : open ? collapsed : expanded;
    previous?.cancel();
    const finish = () => {
      if (!open) show(false);
      panel.inert = false;
      popoverMotions.delete(panel);
    };
    if (!panel.animate || root.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
    } else {
      const motion = panel.animate([from, open ? expanded : collapsed], {
        duration: 180, easing: style.getPropertyValue('--ac-ease').trim() || 'ease', fill: 'both',
      });
      popoverMotions.set(panel, motion);
      motion.onfinish = () => {
        if (popoverMotions.get(panel) !== motion) return;
        finish();
        motion.cancel();
      };
    }
    return true;
  }

  function enhanceSelects(scope) {
    const ux = root.Xped?.ux;
    if (!studio || !ux?.enhanceNativeSelect) return;
    const selects = [...scope.querySelectorAll(optionSelector)];
    if (scope.matches?.(optionSelector)) selects.push(scope);
    for (const select of selects) {
      select.dataset.appSelect = '';
      ux.enhanceNativeSelect(select);
    }
  }

  function initSelectTypeahead() {
    let current;
    let letters = '';
    let lastAt = 0;
    doc.addEventListener('keydown', event => {
      // Autofill can dispatch a keydown without a key.
      if (typeof event.key !== 'string' || event.key.length !== 1 || event.key === ' ' || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const select = event.target.closest?.('.app-select-upgraded');
      if (!select || event.target.closest('input') || select.querySelector('.app-select-search')) return;
      const now = Date.now();
      const letter = event.key.toLocaleLowerCase(doc.documentElement.lang);
      if (current !== select || now - lastAt > 700 || letters === letter) letters = '';
      current = select;
      lastAt = now;
      letters += letter;
      const options = [...select.querySelectorAll('[role="option"]:not([disabled])')];
      const previous = options.indexOf(doc.activeElement);
      const ordered = letters.length === 1 ? options.slice(previous + 1).concat(options.slice(0, previous + 1)) : options;
      const match = ordered.find(option => option.textContent.trim().toLocaleLowerCase(doc.documentElement.lang).startsWith(letters));
      if (!match) return;
      event.preventDefault();
      const trigger = select.querySelector('[aria-haspopup]');
      if (trigger.getAttribute('aria-expanded') === 'false') trigger.click();
      match.focus();
    });
  }

  function syncSegments(group) {
    group.setAttribute('role', 'radiogroup');
    const buttons = group.querySelectorAll('button');
    for (const button of buttons) {
      const selected = button.classList.contains('is-active');
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(selected));
      button.removeAttribute('aria-pressed');
      button.tabIndex = selected ? 0 : -1;
    }
  }

  const tracks = new Map();
  let thumbNumber = 0;
  function repositionSegments() {
    for (const track of tracks.values()) track.position();
  }

  function initSegments(scope) {
    const groups = [...scope.querySelectorAll(trackSelector)];
    if (scope.matches?.(trackSelector)) groups.push(scope);
    if (!groups.length) return;
    const sheet = (doc.querySelector('link[data-elearning-styles]') || doc.querySelector('link[href*="academy-base.css"]'))?.sheet;
    for (const group of groups) {
      if (tracks.has(group)) continue;
      const isRadioGroup = group.matches(segmentSelector);
      const thumb = doc.createElement('span');
      thumb.className = 'academy-segment-thumb';
      thumb.id = 'ac-segment-indicator-' + (++thumbNumber);
      // Both the Studio and the learner serve this same-origin stylesheet under their CSP.
      const geometry = sheet ? sheet.cssRules[sheet.insertRule('#' + thumb.id + ' {}', sheet.cssRules.length)].style : null;
      thumb.setAttribute('aria-hidden', 'true');
      thumb.hidden = true;
      group.classList.add('academy-segment-track');
      // The selected label can change size after showing a panel, loading fonts or resizing.
      function positionThumb() {
        const active = group.querySelector(':scope > button:is(.is-active, [aria-expanded="true"], [aria-pressed="true"], [aria-selected="true"])');
        const visible = Boolean(geometry && active?.offsetWidth);
        group.toggleAttribute('data-segment-ready', visible);
        thumb.hidden = !visible;
        if (!visible) {
          group.removeAttribute('data-segment-animated');
          return;
        }
        geometry.width = active.offsetWidth + 'px';
        geometry.height = active.offsetHeight + 'px';
        geometry.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
        if (!group.hasAttribute('data-segment-animated')) {
          root.requestAnimationFrame(() => {
            if (group.hasAttribute('data-segment-ready')) group.setAttribute('data-segment-animated', '');
          });
        }
      }
      const resize = root.ResizeObserver && new root.ResizeObserver(positionThumb);
      function update(changes) {
        // Language and folder options can arrive after the row, or replace its previous buttons.
        if (!changes || changes.some(change => change.type === 'childList')) {
          if (thumb.parentElement !== group) group.prepend(thumb);
          resize?.disconnect();
          resize?.observe(group);
          for (const button of group.querySelectorAll('button')) {
            resize?.observe(button);
            if (!group.matches('.ac-segments')) continue;
            // Drawing options have a separate count next to the label.
            const label = button.firstElementChild || button;
            if (label !== button) delete button.dataset.segmentLabel;
            if (!label.childElementCount) label.dataset.segmentLabel = label.textContent;
          }
        }
        if (isRadioGroup) syncSegments(group);
        positionThumb();
      }
      update();
      const observer = new MutationObserver(update);
      observer.observe(group, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['class', 'aria-pressed', 'aria-expanded', 'aria-selected'] });
      function onKey(event) {
        const keys = ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        const buttons = [...group.querySelectorAll('button:not(:disabled)')];
        const position = buttons.indexOf(event.target);
        if (position < 0) return;
        let next = (position + (keys.indexOf(event.key) < 2 ? -1 : 1) + buttons.length) % buttons.length;
        if (event.key === 'Home') next = 0;
        if (event.key === 'End') next = buttons.length - 1;
        event.preventDefault();
        buttons[next].click();
        buttons[next].focus();
      }
      if (isRadioGroup) group.addEventListener('keydown', onKey);
      tracks.set(group, {
        position: positionThumb,
        dispose() {
          observer.disconnect();
          resize?.disconnect();
          group.removeEventListener('keydown', onKey);
          thumb.remove();
          group.removeAttribute('data-segment-ready');
          group.removeAttribute('data-segment-animated');
          if (geometry) {
            const index = Array.from(sheet.cssRules).indexOf(geometry.parentRule);
            if (index >= 0) sheet.deleteRule(index);
          }
        },
      });
    }
  }

  function initTips() {
    const tip = doc.createElement('div');
    tip.className = 'academy-control-tip';
    tip.setAttribute('role', 'tooltip');
    tip.id = 'academy-control-tip';
    tip.hidden = true;
    if ('showPopover' in tip) tip.popover = 'manual';
    doc.body.append(tip);
    let active;
    let timer;
    function close() {
      clearTimeout(timer);
      if (active) {
        active.classList.remove('academy-tip-target');
        const ids = (active.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id);
        if (ids.length) active.setAttribute('aria-describedby', ids.join(' '));
        else active.removeAttribute('aria-describedby');
      }
      active = null;
      if (tip.hidePopover && tip.matches(':popover-open')) tip.hidePopover();
      tip.hidden = true;
    }
    function offer(event) {
      const button = event.target.closest?.('button[title], a[title], time[title], [data-academy-tip]');
      if (!button || button.disabled || button.matches('[aria-expanded="true"]')) return;
      if (active === button && (event.type !== 'focusin' || !tip.hidden)) return;
      close();
      if (button.title) {
        button.dataset.academyTip = button.title;
        if (!button.hasAttribute('aria-label') && !button.textContent.trim()) button.setAttribute('aria-label', button.title);
        button.removeAttribute('title');
      }
      active = button;
      const show = () => {
        if (!button.isConnected || button !== active) return close();
        (button.closest('dialog[open]') || doc.body).append(tip);
        tip.textContent = button.dataset.academyTip;
        const ids = (button.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        button.setAttribute('aria-describedby', [...new Set([...ids, tip.id])].join(' '));
        button.classList.add('academy-tip-target');
        tip.hidden = false;
        tip.showPopover?.();
      };
      if (event.type === 'focusin') show();
      else timer = setTimeout(show, 400);
    }
    doc.addEventListener('pointerover', offer);
    doc.addEventListener('focusin', offer);
    for (const name of ['pointerout','focusout']) doc.addEventListener(name, event => {
      if (active?.contains(event.target) && !active.contains(event.relatedTarget)) close();
    });
    doc.addEventListener('pointerdown', close);
    doc.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    // Typing in a field with a tip closes the tip: it would cover what is typed, and may no longer be true.
    doc.addEventListener('beforeinput', event => { if (active?.contains(event.target)) close(); }, true);
    doc.addEventListener('scroll', close, true);
    root.addEventListener('resize', close);
  }

  // A scrolling tab row shows which edges hide more tabs, and keeps the current tab in view.
  const tabRowSelector = 'nav.xc-tabs, [role="tablist"]';
  function syncTabEdges(row) {
    const max = row.scrollWidth - row.clientWidth;
    const start = Math.abs(row.scrollLeft);
    row.classList.toggle('academy-tabs-start', max > 1 && start > 1);
    row.classList.toggle('academy-tabs-end', max > 1 && start < max - 1);
  }
  function revealCurrentTab(row) {
    // Only the row scrolls: a tab row near the bottom of the screen never moves the page while it loads.
    const current = row.querySelector('[aria-current], [aria-selected="true"], .is-active');
    if (current && row.scrollWidth > row.clientWidth) {
      const box = row.getBoundingClientRect(), tab = current.getBoundingClientRect(), padding = 24;
      if (tab.left < box.left + padding) row.scrollLeft -= box.left + padding - tab.left;
      else if (tab.right > box.right - padding) row.scrollLeft += tab.right - box.right + padding;
    }
    syncTabEdges(row);
  }
  function watchTabRow(row) {
    if (row.hasAttribute('data-academy-tabs')) return;
    row.dataset.academyTabs = '';
    row.classList.add('academy-tab-row');
    row.addEventListener('scroll', () => syncTabEdges(row), { passive: true });
    if (root.ResizeObserver) {
      // Loading a translated label or web font can widen tabs without resizing the row.
      const resize = new root.ResizeObserver(() => revealCurrentTab(row));
      resize.observe(row);
      for (const tab of row.querySelectorAll('[role="tab"], a')) resize.observe(tab);
    }
    if (root.MutationObserver) {
      new root.MutationObserver(() => revealCurrentTab(row)).observe(row, {
        subtree: true, attributeFilter: ['aria-selected', 'aria-current']
      });
    }
    revealCurrentTab(row);
  }
  function initTabRows(scope) {
    if (!studio) return;
    const rows = [...scope.querySelectorAll(tabRowSelector)];
    if (scope.matches?.(tabRowSelector)) rows.push(scope);
    rows.forEach(watchTabRow);
  }

  // Typing in an open action menu moves to the next item that starts with those letters.
  function initMenuTypeahead() {
    let current;
    let letters = '';
    let lastAt = 0;
    doc.addEventListener('keydown', event => {
      // Autofill can dispatch a keydown without a key.
      if (typeof event.key !== 'string' || event.key.length !== 1 || event.key === ' ' || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const menu = event.target.closest?.('[role="menu"], .el-dd-menu[role="listbox"]');
      if (!menu) return;
      const lang = doc.documentElement.lang;
      const now = Date.now();
      const letter = event.key.toLocaleLowerCase(lang);
      if (current !== menu || now - lastAt > 700 || letters === letter) letters = '';
      current = menu;
      lastAt = now;
      letters += letter;
      const items = [...menu.querySelectorAll(':is([role="menuitem"], [role="option"]):not([disabled]):not([aria-disabled="true"])')];
      const previous = items.indexOf(doc.activeElement);
      const ordered = letters.length === 1 ? items.slice(previous + 1).concat(items.slice(0, previous + 1)) : items;
      const match = ordered.find(item => (item.firstElementChild?.textContent || item.textContent).trim().toLocaleLowerCase(lang).startsWith(letters)
        || item.textContent.trim().toLocaleLowerCase(lang).startsWith(letters));
      if (!match) return;
      event.preventDefault();
      match.focus();
    });
  }

  // One busy state for long-running actions. The button keeps its width,
  // shows the shared spinner, ignores further clicks and the start is announced once.
  let busyRegion;
  function busy(button, on, label) {
    if (!button) return;
    button.disabled = !!on;
    if (on) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    if (!on) return;
    if (!busyRegion) {
      busyRegion = doc.createElement('p');
      busyRegion.className = 'sr-only';
      busyRegion.setAttribute('role', 'status');
      busyRegion.setAttribute('aria-live', 'polite');
      doc.body.append(busyRegion);
    }
    const uiText = root.Xped.i18n.t;
    const action = (label || button.getAttribute('aria-label') || button.textContent || '').trim();
    busyRegion.textContent = '';
    root.setTimeout(() => {
      if (button.isConnected && button.getAttribute('aria-busy') === 'true') {
        busyRegion.textContent = uiText('controls.workingAction', { action });
      }
    }, 50);
  }

  // A station per node; real step counts and measured reach are optional.
  function routeStrip(stations, options = {}) {
    const strip = doc.createElement('span');
    const size = ['compact', 'regular', 'large'].includes(options.size) ? options.size : 'regular';
    strip.className = 'academy-route-strip is-' + size;
    if (options.label) {
      strip.setAttribute('role', 'img');
      strip.setAttribute('aria-label', options.label);
    } else strip.setAttribute('aria-hidden', 'true');
    for (const station of stations || []) {
      const node = doc.createElement('span');
      node.className = 'academy-route-station';
      if (Number.isFinite(station.reached)) node.dataset.reach = station.reached < .35 ? 'low' : station.reached < .75 ? 'middle' : 'high';
      const count = Array.isArray(station.steps) ? station.steps.length : Number(station.steps) || 0;
      for (let i = 0; i < Math.min(5, count); i++) node.append(doc.createElement('i'));
      strip.append(node);
    }
    return strip;
  }

  function init() {
    enhanceSelects(doc);
    if (studio) {
      // On Safari a tap can send mousedown after pointerup and move focus to the page.
      // Keep the calendar or menu open until the click reaches the requested action.
      doc.addEventListener('mousedown', event => {
        if (event.button === 0 && event.target.closest?.(
          '.app-date button, .app-menu-panel [role="menuitem"], .el-dd.is-open button'
        )) event.preventDefault();
      });
      initSelectTypeahead();
      initMenuTypeahead();
      initTabRows(doc);
      // A drawing dialog can open many times. Its observers and measured rule live only while it is open.
      // Most editor changes need no enhancement, so use one combined lookup for newly added nodes.
      const enhanced = optionSelector + ', ' + tabRowSelector + ', ' + trackSelector;
      new MutationObserver(changes => {
        if (changes.some(change => change.removedNodes.length)) {
          for (const [group, track] of tracks) {
            if (group.isConnected) continue;
            track.dispose();
            tracks.delete(group);
          }
        }
        for (const change of changes) for (const node of change.addedNodes) {
          if (node.nodeType !== 1 || !node.isConnected) continue;
          if (!node.matches(enhanced) && !node.querySelector(enhanced)) continue;
          if (!node.closest('.app-select-upgraded')) enhanceSelects(node);
          initTabRows(node);
          initSegments(node);
        }
      }).observe(doc.body, { childList: true, subtree: true });
    }
    initSegments(doc);
    if (doc.fonts?.ready) doc.fonts.ready.then(repositionSegments);
    initTips();
  }
  function initials(name, email) {
    const raw = String(name || '').trim() || String(email || '').split('@')[0] || '';
    const parts = raw.split(/[\s.@_-]+/).filter(Boolean);
    if (!parts.length) return '?';
    return parts.slice(0, 2).map(word => word.charAt(0)).join('').toUpperCase();
  }

  function avatar(name, email) {
    const badge = doc.createElement('span');
    badge.className = 'ac-avatar';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = initials(name, email);
    return badge;
  }

  root.XpedAcademyControls = { routeStrip, busy, initials, avatar, repositionSegments, setPopover };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
