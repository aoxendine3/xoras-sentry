'use strict';
/**
 * Development: serve the app screens in a browser.
 *   --home <dir>             use a test home folder (also used as HOME for the tools we run)
 *   --fake-dataless a,b      pretend projects named a and b have files iCloud moved off this Mac
 *   --slow-scan a,b          make the scans of projects a and b hang (to try Stop and Skip)
 *   --no-open-links          print links instead of opening them in the browser
 *   --pretend-missing a,b    act as if the commands a and b (xoras-sentry, gh) were not on this Mac
 * Put fake tools (gh, code, …) in <home>/.fakebin to try installs without touching real accounts.
 */
const path = require('path');
const arg = (f) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : undefined; };
const home = arg('--home');
if (home) {
    process.env.HOME = path.resolve(home);
    const fake = path.join(process.env.HOME, '.fakebin');
    process.env.PATH = `${fake}:${process.env.PATH}`;
}
const { createServer } = require('./server.cjs');
const names = (s) => new Set(String(s || '').split(',').filter(Boolean));
const fakeDataless = names(arg('--fake-dataless'));
const slow = names(arg('--slow-scan'));
const opts = { home: home && path.resolve(home), version: 'dev' };
if (fakeDataless.size) {
    const real = require('./server.cjs').datalessProbe;
    opts.datalessProbe = async (dir) => (fakeDataless.has(path.basename(dir)) ? { target: dir, dataless: 412, sample: ['src/index.js', 'README.md', '.git/index'], partial: false } : real(dir));
}
// A scan that never ends, with a child of its own, so Stop must end the whole group.
if (slow.size) opts.scanCommand = (t) => (slow.has(path.basename(t)) ? ['/bin/sh', ['-c', 'sleep 600 & sleep 600; wait']] : null);
if (arg('--pretend-missing')) opts.hideCommands = [...names(arg('--pretend-missing'))];
// Starring in dev only ever reaches a fake gh: never the real account's.
if (home) {
    const fakeGh = path.join(process.env.HOME, '.fakebin', 'gh');
    opts.gh = require('fs').existsSync(fakeGh) ? fakeGh : '/usr/bin/false';
}
if (process.argv.includes('--no-open-links')) opts.openUrl = async (u) => console.log(`open ${u}`);
const s = createServer(opts);
s.listen().then((url) => console.log(url));
process.on('SIGINT', () => { s.stopAll(); setTimeout(() => process.exit(0), 300); });
