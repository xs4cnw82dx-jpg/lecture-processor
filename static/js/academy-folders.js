(function () {
  'use strict';
  var uiText = typeof window !== 'undefined' && window.Xped && window.Xped.i18n ? window.Xped.i18n.t : function (message) { return message; };

  window.XpedAcademyFolders = function (api, reload, render) {
    function byId(id) { return document.getElementById('academy-folder-' + id); }
    var bar = byId('bar');
    var filter = byId('filter');
    var dialog = byId('dialog');
    var name = byId('name');
    var destination = byId('destination');
    var confirm = byId('confirm');
    var error = byId('error');
    var folders = [];
    var editing = null;
    var icons = window.XpedElearningIcons;
    var folderIcon = window.Xped.dom.folderIcon;

    /* Pinned folders stand as buttons in the bar; pressing one again shows all expeditions. */
    var pins = byId('pins');
    var pinDialog = byId('pin-dialog');
    var MAX_PINS = 3;
    function pinned() {
      return folders.filter(function (folder) { return folder.pinned && !folder.deleting; });
    }
    var changingPins = false;
    async function togglePin(folder) {
      if (changingPins || current(folder.id) !== folder) return;
      if (!folder.pinned && pinned().length >= MAX_PINS) { openPins(); return; }
      changingPins = true;
      try {
        await api('/api/academy/folders/pinned', { method: 'PUT', body: JSON.stringify({ folderId: folder.id, pinned: !folder.pinned }) });
        await reload();
        if (document.activeElement === document.body) focusSelect(filter);
      } catch (err) {
        if (err.code !== 'auth/session-changed') window.Xped.ux.toast(err.message, { type: 'error' });
      } finally { changingPins = false; }
    }
    function drawPins() {
      pins.replaceChildren.apply(pins, pinned().slice(0, MAX_PINS).map(function (folder) {
        var group = document.createElement('div');
        group.className = 'ac-folder-shortcut';
        var label = folderName(folder.id);
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'ac-pin';
        button.dataset.folder = folder.id;
        var name = document.createElement('span');
        name.translate = false;
        name.textContent = label;
        button.append(folderIcon(folder.id), name);
        button.setAttribute('aria-pressed', String(filter.value === folder.id));
        button.addEventListener('click', function () {
          filter.value = filter.value === folder.id ? '*' : folder.id;
          filter.dispatchEvent(new Event('change', { bubbles: true }));
        });
        var more = folderMenu(uiText('library.folderMenuFor', { folder: label }), folderItems(folder));
        group.append(button, more.el);
        contextMenu(group, function (event) { event.preventDefault(); showMenu(more); });
        return group;
      }));
    }
    function openPins() {
      var list = byId('pin-list');
      list.replaceChildren.apply(list, folders.filter(function (folder) { return !folder.deleting; }).map(function (folder) {
        var label = document.createElement('label');
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.value = folder.id;
        box.checked = !!folder.pinned;
        var name = document.createElement('span');
        name.textContent = folderOption(folder).textContent;
        name.translate = folder.id === 'account-review';
        label.append(box, folderIcon(folder.id), name);
        return label;
      }));
      limitPins();
      byId('pin-error').hidden = true;
      pinDialog.showModal();
    }
    function limitPins() {
      var boxes = Array.from(byId('pin-list').querySelectorAll('input'));
      var full = boxes.filter(function (box) { return box.checked; }).length >= MAX_PINS;
      boxes.forEach(function (box) { box.disabled = full && !box.checked; });
    }
    byId('pin-list').addEventListener('change', limitPins);
    byId('pin-cancel').addEventListener('click', function () { pinDialog.close(); });
    byId('pin-form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var button = event.target.querySelector('[type=submit]');
      button.disabled = true;
      try {
        await api('/api/academy/folders/pinned', { method: 'PUT', body: JSON.stringify({
          folders: Array.from(byId('pin-list').querySelectorAll('input:checked'), function (box) { return box.value; }) }) });
        pinDialog.close();
        await reload();
      } catch (err) {
        byId('pin-error').textContent = err.message;
        byId('pin-error').hidden = false;
      } finally { button.disabled = false; }
    });

    function current(id) { return folders.find(function (folder) { return folder.id === id; }); }

    function option(text, value, literal) {
      var item = new Option(text, value);
      if (literal) item.setAttribute('translate', 'no');
      return item;
    }

    function folderOption(folder) {
      const label = folder.id === 'account-review' ? uiText('library.reviewFolder') : folder.name;
      return option(label, folder.id, folder.id !== 'account-review');
    }

    function folderMenu(label, items) {
      var dropdown = icons.createDropdown({
        className: 'ac-folder-menu', leadingIcon: 'more', fixedLabel: '', showChevron: false, ariaLabel: label, align: 'right', items: items,
      });
      var list = dropdown.el.querySelector('.el-dd-menu');
      list.setAttribute('aria-label', label);
      // The first pin can be close to the left edge. Open inwards on either side of the screen.
      function place() {
        if (dropdown === menu && menu.trigger.getAttribute('aria-expanded') === 'false') actions(contextFolder || current(filter.value));
        var rect = dropdown.trigger.getBoundingClientRect();
        list.classList.toggle('is-right', rect.right >= list.offsetWidth + 12);
        list.classList.toggle('is-up', innerHeight - rect.bottom < list.offsetHeight + 12 && rect.top > innerHeight - rect.bottom);
      }
      dropdown.trigger.addEventListener('click', place, true);
      dropdown.trigger.addEventListener('keydown', place, true);
      return dropdown;
    }
    function folderItems(folder) {
      var items = [];
      if (!folder.deleting) items.push({
        label: folder.pinned ? uiText('library.unpinFolder') : uiText('library.pinFolder'),
        icon: 'pin', onClick: function () { togglePin(folder); },
      });
      if (folder.id !== 'account-review') {
        if (!folder.deleting) items.push({ label: uiText('Rename folder'), icon: 'pencil', onClick: function () { open('rename', null, folder); } });
        if (items.length) items.push({ divider: true });
        items.push({ label: uiText('Delete folder'), icon: 'trash', danger: true, onClick: function () { open('delete', null, folder); } });
      }
      return items;
    }
    function contextMenu(node, show) {
      node.addEventListener('contextmenu', show);
      node.addEventListener('keydown', function (event) {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) show(event);
      });
    }
    function showMenu(dropdown) {
      dropdown.setOpen(false);
      dropdown.trigger.click();
    }
    var menu = folderMenu(uiText('library.folderActions'), []);
    byId('menu').append(menu.el);
    function actions(selected) {
      var items = selected ? folderItems(selected) : [];
      if (items.length) items.push({ divider: true });
      items.push({ label: uiText('New folder'), icon: 'folder', onClick: function () { open('create'); } });
      if (folders.some(function (folder) { return !folder.deleting; })) items.push({ label: uiText('library.pinAction'), icon: 'pin', onClick: openPins });
      menu.setItems(items);
      if (selected) {
        var title = window.Xped.dom.el('div', 'ac-folder-menu-name', folderName(selected.id));
        title.prepend(folderIcon(selected.id));
        menu.el.querySelector('.el-dd-menu').prepend(title);
      }
    }
    // Right-clicking an option acts on that folder, without changing the course filter.
    var contextFolder;
    contextMenu(bar, function (event) {
      var trigger = event.target.closest('#academy-folder-filter-button, #academy-folder-filter-menu .app-select-item');
      if (!trigger) return;
      var folder = current(trigger.dataset.value ?? filter.value);
      if (!folder) return;
      event.preventDefault();
      filter._appSelectInstance.setOpen(false);
      contextFolder = folder;
      showMenu(menu);
      contextFolder = null;
    });
    function showSelection() {
      actions(current(filter.value));
      pins.querySelectorAll('.ac-pin').forEach(function (button) {
        button.setAttribute('aria-pressed', String(filter.value === button.dataset.folder));
      });
    }
    function refresh(select) {
      var control = window.Xped.ux.refreshEnhancedSelect(select);
      if (!control) return;
      control.menu.querySelectorAll('.app-select-item').forEach(function (item) {
        if (current(item.dataset.value)) item.prepend(folderIcon(item.dataset.value));
      });
    }
    function focusSelect(select) { (select._appSelectInstance ? select._appSelectInstance.button : select).focus(); }

    function update(rows, show, selection) {
      var previous = selection === undefined ? filter.value : selection;
      folders = rows || [];
      filter.replaceChildren(option(uiText('library.allFolders'), '*'), option(uiText('Unfiled'), ''));
      folders.forEach(function (folder) { filter.add(folderOption(folder)); });
      filter.value = previous === '' || current(previous) ? previous : '*';
      refresh(filter);
      bar.hidden = !show;
      drawPins();
      showSelection();
    }

    function close() {
      editing = null;
      if (dialog.open) dialog.close();
      if (pinDialog.open) pinDialog.close();
      name.value = '';
      destination.replaceChildren();
      error.hidden = true;
    }

    function open(action, course, selected) {
      var naming = action === 'create' || action === 'rename';
      editing = { action: action, course: course, folder: selected };
      confirm.disabled = false;
      byId('cancel').disabled = false;
      error.hidden = true;
      byId('name-field').hidden = !naming;
      byId('destination-field').hidden = action !== 'move';
      byId('delete-note').hidden = action !== 'delete';
      if (action === 'delete') byId('removing').replaceChildren(folderIcon(selected.id), selected.name);
      name.required = naming;
      name.value = action === 'rename' ? selected.name : '';
      var titles = { create: uiText('New folder'), rename: uiText('Rename folder'), delete: uiText('Delete folder'), move: uiText('Move expedition') };
      byId('title').textContent = titles[action];
      confirm.textContent = action === 'delete' ? uiText('Delete folder') : action === 'move' ? uiText('Move') : uiText('Save');
      confirm.className = action === 'delete' ? 'btn danger' : 'btn primary';
      if (action === 'move') {
        destination.replaceChildren(option(uiText('Unfiled'), ''));
        folders.filter(function (folder) { return !folder.deleting; }).forEach(function (folder) {
          destination.add(folderOption(folder));
        });
        destination.value = current(course.folderId) && !current(course.folderId).deleting ? course.folderId : '';
        refresh(destination);
      }
      dialog.showModal();
      if (action === 'move') focusSelect(destination);
      else (naming ? name : byId('cancel')).focus();
    }

    filter.addEventListener('change', function () { showSelection(); render(); });
    byId('cancel').addEventListener('click', close);
    dialog.addEventListener('cancel', function (event) {
      if (confirm.disabled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    byId('form').addEventListener('submit', async function (event) {
      event.preventDefault();
      var operation = editing;
      if (!operation || confirm.disabled) return;
      confirm.disabled = true;
      byId('cancel').disabled = true;
      dialog.setAttribute('closedby', 'none');
      error.hidden = true;
      var action = operation.action;
      var target = destination.value || '';
      var previousFolder = operation.course ? operation.course.folderId || '' : '';
      var url = '/api/academy/folders';
      var options = { method: 'POST', body: JSON.stringify({ name: name.value.trim() }) };
      if (action === 'move') {
        url = '/api/academy/expeditions/' + encodeURIComponent(operation.course.id) + '/folder';
        options = { method: 'PUT', body: JSON.stringify({ folderId: destination.value }) };
      } else if (action !== 'create') {
        url += '/' + encodeURIComponent(operation.folder.id);
        options = action === 'delete' ? { method: 'DELETE' } : { method: 'PATCH', body: options.body };
      }
      try {
        var data = await api(url, options);
        if (editing !== operation) return;
        close();
        await reload(action === 'create' ? data.id : undefined);
        if (action === 'delete') focusSelect(filter);
        if (action === 'move' && target !== previousFolder) moved(operation.course, target, previousFolder);
      } catch (err) {
        if (editing === operation && err.code !== 'auth/session-changed') {
          error.textContent = err.message;
          error.hidden = false;
        }
      } finally {
        if (editing === operation || !editing) {
          confirm.disabled = false;
          byId('cancel').disabled = false;
          dialog.setAttribute('closedby', 'any');
        }
      }
    });

    function folderName(id) {
      var folder = current(id);
      return folder ? folderOption(folder).textContent : uiText('Unfiled');
    }
    // Moving says where the expedition went and offers the way back, like archiving and the trash.
    function moved(course, target, previousFolder) {
      window.Xped.ux.toast(uiText('library.movedTo', { folder: folderName(target) }), { type: 'success', action: {
        label: uiText('trash.undo'),
        onClick: async function () {
          try {
            await api('/api/academy/expeditions/' + encodeURIComponent(course.id) + '/folder', { method: 'PUT', body: JSON.stringify({ folderId: previousFolder }) });
            await reload();
          } catch (err) { if (err.code !== 'auth/session-changed') window.Xped.ux.toast(err.message, { type: 'error' }); }
        },
      } });
    }

    return {
      update: update,
      name: function (id) { return id && current(id) ? folderName(id) : ''; },
      reset: function () { close(); update([], false, '*'); },
      selected: function () { return filter.value !== '*'; },
      matches: function (course) {
        if (filter.value === '*') return true;
        if (course.role !== 'owner') return false;
        var folder = current(course.folderId);
        return (folder ? folder.id : '') === filter.value;
      },
      reveal: function (course) {
        if (this.matches(course)) return;
        filter.value = '*';
        showSelection();
      },
      move: function (course) { open('move', course); },
      showAll: function () {
        filter.value = '*';
        refresh(filter);
        filter.dispatchEvent(new Event('change', { bubbles: true }));
        focusSelect(filter);
      },
    };
  };
})();
