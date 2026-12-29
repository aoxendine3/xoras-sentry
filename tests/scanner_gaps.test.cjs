'use strict';
// Regression tests for three gaps found by Sentry Lab (2026-12-21):
//  1. split keys ("sk_live_" + "…", template literals) were never joined: a raw-text prefilter skipped the file;
//  2. keys inside JS/TS comments were never scanned;
//  3. --history read only `git log -n 100` of the current branch, and never a merge resolution.
// Token-shaped strings are assembled at run time from pieces, so this file holds no real-looking key.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { deepAudit } = require('../packages/core/src/scanner.cjs');
const { getSecretPatterns } = require('../packages/core/src/policy.cjs');
const { auditHistory } = require('../packages/core/src/history.cjs');

const P = getSecretPatterns(process.cwd());
const j = (...p) => p.join('');
const body = (n, seed) => Array.from({ length: n }, (_, i) => 'Ab3Xk9Qz7Lm2'[(i * 7 + seed) % 12]).join('');
const audit = src => { const out = []; deepAudit(src, new Map(), out, 'case.js', P); return out; };

test('split Stripe key across + is joined and caught', () => {
  const out = audit(`const s = "${j('sk_', 'live_')}" + "${body(28, 1)}";\nmodule.exports = s;\n`);
  assert.deepStrictEqual(out.map(o => [o.type, o.line]), [['Stripe', 1]]);
});

test('split across three pieces in an object property is caught once', () => {
  const out = audit(`module.exports = { pay: "${j('sk', '_')}" + "${j('li', 've_')}" + "${body(28, 2)}" };\n`);
  assert.deepStrictEqual(out.map(o => o.type), ['Stripe']);
});

test('template literal with static pieces is joined and caught', () => {
  const out = audit(`const t = \`${j('sk-', 'ant-')}\${"api03"}-${body(40, 3)}\`;\n`);
  assert.deepStrictEqual(out.map(o => [o.type, o.line]), [['Anthropic', 1]]);
});

test('ordinary concatenation and dynamic templates stay clean', () => {
  assert.strictEqual(audit(`const a = "hello" + " world";\nconst b = \`\${x}${j('sk_', 'live_')}\`;\nconst c = "${j('sk_', 'live_')}" + userInput;\n`).length, 0);
});

test('key in a line comment and in a block comment is caught at its line', () => {
  const out = audit(`const a = 1;\n// old key: ${j('gh', 'p_', body(36, 4))}\n/*\n  backup ${j('AK', 'IA', 'Q7RZ2KD9LM4XW8PB')}\n*/\nmodule.exports = a;\n`);
  assert.deepStrictEqual(out.map(o => [o.type, o.line]).sort(), [['AWS', 4], ['GitHub_PAT', 2]]);
});

test('placeholders and Generic prose in comments are not reported', () => {
  assert.strictEqual(audit(`// password: see the vault\n// api_key = "your_api_key"\nmodule.exports = 1;\n`).length, 0);
});

test('history walks side branches and commits older than 100', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-gaps-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'ignore' });
  try {
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'old.js'), `module.exports = "${j('sk_', 'live_', body(28, 5))}";\n`); g('add', '-A'); g('commit', '-q', '-m', 'old');
    fs.writeFileSync(path.join(dir, 'old.js'), 'module.exports = process.env.K;\n'); g('add', '-A'); g('commit', '-q', '-m', 'fix');
    for (let i = 0; i < 105; i++) g('commit', '-q', '--allow-empty', '-m', `filler ${i}`);
    g('checkout', '-q', '-b', 'side');
    fs.writeFileSync(path.join(dir, 'aws.env'), `KEY=${j('AK', 'IA', 'Q7RZ2KD9LM4XW8PB')}\n`); g('add', '-A'); g('commit', '-q', '-m', 'side');
    g('checkout', '-q', 'main');

    const all = await auditHistory(dir, P);
    assert.deepStrictEqual(all.map(f => `${f.file}:${f.type}`).sort(), ['aws.env:AWS', 'old.js:Stripe']);
    assert.strictEqual(all.commitsTotal, 108);
    assert.strictEqual(all.commitsScanned, 3, 'the three commits that change a file are read; empty ones hold nothing');

    // there is no limit any more: an old caller's maxCommits option is ignored
    const asked = await auditHistory(dir, P, { maxCommits: 50 });
    assert.ok(asked.some(f => f.file === 'old.js'), 'no option can cut the history short');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('history reads a key typed by hand into a merge resolution', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-gaps-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'ignore' });
  try {
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.md'), 'one\n'); g('add', '-A'); g('commit', '-q', '-m', 'one');
    g('checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(dir, 'b.md'), 'two\n'); g('add', '-A'); g('commit', '-q', '-m', 'two');
    g('checkout', '-q', 'main');
    try { g('merge', '--no-commit', '--no-ff', 'feat'); } catch (_e) { /* merge stops before committing */ }
    fs.writeFileSync(path.join(dir, 'b.md'), `two\ntoken ${j('np', 'm_', body(36, 6))}\n`);
    g('add', '-A'); g('commit', '-q', '-m', 'merge');
    const found = await auditHistory(dir, P);
    assert.ok(found.some(f => f.file === 'b.md' && f.line === 2), 'the merge commit\'s hand-added line is read');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Three more fixes (2026-12-22): the git-ignore lookup walked a whole enclosing repo
// (a home folder that is a git repo cost ~15 s per scan), --sign wrote its receipt
// through a planted symlink, and --history hung on iCloud-only git files.
const BIN = path.join(__dirname, '..', 'bin', 'xoras-sentry.cjs');
const { findGitDir, icloudOnlyGitFiles } = require('../packages/core/src/history.cjs');

test('scanning a subfolder of a repo still skips git-ignored files, and asks git only about that folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-sub-'));
  try {
    const key = j('AK', 'IA', 'Q7RZ2KD9LM4XW8PB');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, '.gitignore'), 'sub/ignored.js\nbuild/\n');
    fs.mkdirSync(path.join(dir, 'sub', 'build'), { recursive: true });
    for (const f of ['sub/ignored.js', 'sub/kept.js', 'sub/build/b.js']) fs.writeFileSync(path.join(dir, f), `const a = "${key}";\n`);
    // A finding makes the scan exit 1, so read stdout without treating that as an error.
    const run = require('child_process').spawnSync('node', [BIN, path.join(dir, 'sub'), '--secrets-only', '--json'], { encoding: 'utf8' });
    assert.strictEqual(run.status, 1);
    const r = JSON.parse(run.stdout);
    assert.strictEqual(r.stats.skipped.gitIgnored, 1);
    assert.deepStrictEqual(r.findings.hardcodedSecrets.map(x => x.file).sort(), ['kept.js']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--sign refuses to write its receipt through a symlink', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-sign-'));
  const victim = path.join(os.tmpdir(), `sentry-victim-${process.pid}`);
  try {
    fs.writeFileSync(victim, 'original');
    fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
    fs.symlinkSync(victim, path.join(dir, '.xoras-sentry-receipt.json'));
    let failed = false;
    try {
      execFileSync('node', [BIN, dir, '--sign', '--secrets-only'], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, XORAS_SENTRY_SIGNING_KEY: '0123456789abcdef0123' } });
    } catch (e) { failed = /symbolic link/.test(String(e.stderr) + String(e.stdout)); }
    assert.ok(failed, 'the scan fails closed and says why');
    assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'original');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(victim, { force: true }); }
});

test('the iCloud check finds the git dir (folder or .git file) and passes a normal repo', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-ic-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.mkdirSync(path.join(dir, 'deep', 'er'), { recursive: true });
    assert.strictEqual(fs.realpathSync(findGitDir(path.join(dir, 'deep', 'er'))), fs.realpathSync(path.join(dir, '.git')));
    const wt = path.join(dir, 'wt'); fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(dir, '.git')}\n`);
    assert.strictEqual(fs.realpathSync(findGitDir(wt)), fs.realpathSync(path.join(dir, '.git')));
    assert.strictEqual(icloudOnlyGitFiles(dir).count, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
