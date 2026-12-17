/* One language choice for the live phone and self-paced player. Each supplies its own offered languages
   and remembers the selection with the meeting or course. */
(function (root) {
  'use strict';

  const { dom: { el }, i18n } = root.Xped;
  const { icon } = root.XpedElearningIcons;

  function button(className) {
    const node = el('button', className);
    node.type = 'button';
    return node;
  }

  function create(select) {
    const trigger = button('xp-language');
    trigger.hidden = true;
    trigger.setAttribute('aria-haspopup', 'dialog');
    const code = el('span');
    code.translate = false;
    trigger.append(icon('globe', 21), code);
    const dialog = el('dialog', 'xp-language-picker');
    const title = el('h2');
    title.id = 'xp-language-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const close = button('xp-language-close');
    close.append(icon('x', 20));
    close.addEventListener('click', () => dialog.close());
    const header = el('div', 'xp-language-head');
    header.append(title, close);
    const list = el('div', 'xp-language-list');
    dialog.append(header, list);
    document.body.append(dialog);
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const { left, top, right, bottom } = dialog.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
    });
    trigger.addEventListener('click', () => {
      dialog.showModal();
      list.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
    });

    let rendered;
    function update(enabled, current) {
      const options = enabled.filter(language => language === 'nl' || language === 'de');
      const key = options.join('-') + ':' + current;
      if (rendered === key) return;
      rendered = key;
      if (dialog.open) dialog.close();
      trigger.hidden = options.length < 2;
      if (trigger.hidden) return;
      const uiText = (key, values) => i18n.tIn(current, key, values);
      const names = { nl: uiText('participation.nl'), de: uiText('participation.de') };
      code.textContent = current.toUpperCase();
      trigger.setAttribute('aria-label', uiText('participation.changeLanguage', { current: names[current] }));
      title.textContent = uiText('participation.language');
      close.setAttribute('aria-label', uiText('participation.closeLanguage'));
      list.replaceChildren();
      for (const language of options) {
        const row = button('xp-language-option');
        row.lang = language;
        row.translate = false;
        row.setAttribute('aria-pressed', String(current === language));
        const badge = el('span', 'xp-language-code', language.toUpperCase());
        badge.setAttribute('aria-hidden', 'true');
        row.append(badge, names[language]);
        if (language === current) row.append(icon('check', 22));
        row.addEventListener('click', () => {
          dialog.close();
          select(language);
        });
        list.append(row);
      }
    }
    return { trigger, update };
  }

  root.XpedParticipantLanguage = { create };
})(window);
