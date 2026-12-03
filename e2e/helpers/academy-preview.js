const { test: base, expect } = require('@playwright/test');
const { startAcademyServer } = require('./academy-server');

const test = base.extend({
  academyOrigin: [async ({}, use) => {
    const server = await startAcademyServer({ memory: false });
    try { await use(server.origin); } finally { await server.stop(); }
  }, { scope: 'worker' }],
});

async function prepareAcademyPage(page, origin) {
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.addInitScript(() => {
    const user = { uid: 'studio-owner', email: 'studio@example.test', displayName: 'Studio', emailVerified: true, getIdToken: async () => 'academy-preview-token' };
    let app;
    const auth = { currentUser: user, onAuthStateChanged(callback) { queueMicrotask(() => callback(user)); return () => {}; } };
    window.firebase = {
      app() { if (!app) throw new Error('No preview app'); return app; },
      initializeApp(options) {
        if (options.projectId !== 'demo-xped-academy') throw new Error('Preview project required');
        app = { options };
        return app;
      },
      auth: () => auth,
    };
  });
}

module.exports = { test, expect, prepareAcademyPage };
