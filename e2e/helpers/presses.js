// The three ways people press a control. With a mouse they hold the button for about a tenth of a second. In that time
// Safari has already moved the focus, long enough for a menu to close before the click.
module.exports = {
  presses: {
    mouse: control => control.click({ delay: 120 }),
    finger: control => control.tap(),
    keyboard: control => control.press('Enter'),
  },
};
