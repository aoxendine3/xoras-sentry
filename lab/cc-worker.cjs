'use strict';
// Runs one Command Center report in its own process, so a slow scan (the scanner calls git
// synchronously) never blocks the lab server. Usage: node cc-worker.cjs <scan|history|ci> <target>
// Prints the report as JSON on stdout; on failure prints {"error": "..."} and exits 2.
const cc = require('./command.cjs');
const FN = { scan: cc.scanReport, history: cc.historyReport, ci: cc.ciReport };
const [kind, target] = process.argv.slice(2);
(async () => {
  if (!FN[kind]) throw new Error(`unknown report: ${kind}`);
  const r = await FN[kind](target);
  process.stdout.write(JSON.stringify(r));
})().catch(e => { process.stdout.write(JSON.stringify({ error: String(e && e.message || e) })); process.exitCode = 2; });
