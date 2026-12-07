const { test: base, expect } = require('@playwright/test');
const { startAcademyServer } = require('./academy-server');

/* Signs a page in on the isolated Academy server, or every page of a browser context. */
async function signIn(target, academyOrigin, identity = {uid:'studio-owner', email:'studio@example.test', token:'academy-preview-token'}) {
  await target.route('**/*', route => new URL(route.request().url()).origin === academyOrigin ? route.continue() : route.abort());
  await target.addInitScript(({uid, email, token}) => {
    let app;
    const user = {uid, email, emailVerified:true, getIdToken:async ()=>token};
    const auth = {currentUser:user, onAuthStateChanged(cb) { queueMicrotask(()=>cb(this.currentUser)); return ()=>{}; }};
    window.firebase = {app() { if(!app) throw Error('Not initialized'); return app; }, initializeApp(options) { app = {options}; return app; }, auth:()=>auth};
  }, identity);
}

const test = base.extend({
  academyOrigin: [async ({}, use) => {
    const server = await startAcademyServer();
    try { await use(server.origin); } finally { await server.stop(); }
  }, {scope:'worker'}],
  academyPage: async ({page, academyOrigin}, use) => {
    await signIn(page, academyOrigin);
    await use(page);
  }
});
module.exports = { test, expect, signIn };
