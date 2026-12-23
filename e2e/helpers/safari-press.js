// Linux WebKit can focus a pressed button. In the pointer regression cases, reproduce
// Safari's focus transfer to the surrounding area. Leave the native runner alone elsewhere.
function pressLikeSafari() {
  const PRESSED = 'button, a[href], input[type="button"], input[type="submit"], input[type="checkbox"], input[type="radio"]';
  const AROUND = '[tabindex], dialog, [contenteditable]:not([contenteditable="false"])';
  window.addEventListener('mousedown', event => {
    const pressed = event.target instanceof Element && event.target.closest(PRESSED);
    if (!pressed || pressed.hasAttribute('tabindex') || event.defaultPrevented) return;
    event.preventDefault();
    const around = pressed.parentElement?.closest(AROUND);
    if (around) around.focus({ preventScroll: true });
    else document.activeElement?.blur();
  });
}

async function safariButtonFocus({ context, browserName }) {
  if (browserName === 'webkit' && process.platform === 'linux') {
    await context.addInitScript(pressLikeSafari);
  }
}

module.exports = { safariButtonFocus };
