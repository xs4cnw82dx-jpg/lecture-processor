const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');

const python = existsSync('.venv/bin/python') ? '.venv/bin/python' : 'python3';
const LISTENING = /Preview listening on (http:\/\/127\.0\.0\.1:\d+)\r?\n/;

/* Starts the isolated Academy preview on a port the preview binds itself, so a test
   can never reach another server. `memory` gives it an empty in-memory course store
   and the synthetic editor and translator accounts. Resolves with the origin and a
   stop() that waits until the process has exited. */
async function startAcademyServer({ memory = true, timeout = 25_000 } = {}) {
  const child = spawn(python, ['scripts/run_ui_preview.py', memory ? '--academy-memory' : '--academy', '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let origin = null;
  let failure = null;
  // Keep reading both streams for the server's whole life, so a full pipe never blocks it.
  const record = chunk => {
    output = (output + chunk).slice(-4000);
    origin ??= LISTENING.exec(output)?.[1] ?? null;
  };
  child.stdout.on('data', record);
  child.stderr.on('data', record);
  const exited = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', error => { failure = error; resolve(); });
  });
  const stopped = () => failure !== null || child.exitCode !== null || child.signalCode !== null;
  const stop = async () => {
    if (!stopped()) child.kill('SIGTERM');
    await exited;
  };
  const fail = message => new Error(`${message}\n${failure ? failure.message + '\n' : ''}${output}`);
  const deadline = Date.now() + timeout;
  try {
    while (!origin) {
      if (stopped()) throw fail(`The Academy test server stopped before it was ready (exit ${child.exitCode ?? child.signalCode}).`);
      if (Date.now() > deadline) throw fail('The Academy test server did not report its port in time.');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    for (;;) {
      if (stopped()) throw fail(`The Academy test server stopped before it was ready (exit ${child.exitCode ?? child.signalCode}).`);
      if (Date.now() > deadline) throw fail('The Academy test server did not answer /healthz in time.');
      try {
        if ((await fetch(origin + '/healthz')).ok) return { origin, stop };
      } catch (_) { /* Not accepting connections yet. */ }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch (error) {
    await stop();
    throw error;
  }
}

module.exports = { startAcademyServer };
