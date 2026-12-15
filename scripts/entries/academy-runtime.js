// The Academy loads one product-specific browser runtime. Shared identity and
// form behavior are compiled from the same sources as the main application.
import '../../static/js/firebase-bootstrap.js';
import '../../static/js/auth-utils.js';
import '../../static/js/download-utils.js';
import '../../static/js/ux-utils.js';

// The signed-in Studio includes this bundle immediately after Firebase.
// Presenters share the runtime without the Studio header or account controls.
if (document.currentScript?.hasAttribute('data-studio-account')) {
  require('../../static/js/academy-account.js');
}
