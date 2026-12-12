const fs = require('node:fs');
const path = require('node:path');

/* Lists the tests that failed first and passed on a retry. Retries keep a rare hiccup from
   failing a run, so on GitHub every such test gets a warning on the pull request and a line in
   the job summary instead of passing unseen. Elsewhere this reporter stays silent. */

// GitHub's workflow commands: a value may not contain line breaks, and a property no ':' or ','.
const escapeData = text => String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = text => escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');

class FlakySummaryReporter {
  onBegin(config, suite) {
    this.rootDir = config.rootDir;
    this.suite = suite;
  }

  printsToStdio() {
    return false;
  }

  onEnd() {
    if (!process.env.GITHUB_ACTIONS || !this.suite) return;
    const root = process.env.GITHUB_WORKSPACE || process.cwd();
    const flaky = this.suite.allTests().filter(test => test.outcome() === 'flaky').map(test => {
      const [, project, , ...titles] = test.titlePath();
      const file = path.relative(root, test.location.file);
      const tries = test.results.length;
      return { project, file, line: test.location.line, title: titles.join(' › '), tries };
    });
    for (const test of flaky) {
      const message = `[${test.project}] "${test.title}" failed first and passed on try ${test.tries}.`;
      process.stdout.write(`::warning file=${escapeProperty(test.file)},line=${test.line},title=${escapeProperty('Flaky test')}::${escapeData(message)}\n`);
    }
    if (!process.env.GITHUB_STEP_SUMMARY) return;
    const lines = flaky.length
      ? [`### ${flaky.length} flaky ${flaky.length === 1 ? 'test' : 'tests'}`, '',
        'Failed first and passed on a retry, so the job still passed.', '',
        ...flaky.map(test => `- \`${test.file}:${test.line}\` [${test.project}] ${test.title} (passed on try ${test.tries})`)]
      : ['No test passed only on a retry.'];
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n\n');
  }
}

module.exports = FlakySummaryReporter;
