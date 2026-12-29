'use strict';
/**
 * Xoras Sentry app: the changes setup can make. Each one is opt-in, refuses to
 * overwrite anything it did not write, is recorded, and can be undone.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./system.cjs');
const { appDataDir } = require('./platform.cjs');

const HOOK_MARK = '# xoras-sentry-hook v1';
const WORKFLOW_MARK = '# xoras-sentry-workflow v1';
const ZPROFILE_MARK = '# added by Xoras Sentry';
// Pinned, verified commits: the released v2.0.0 action and actions/checkout v4.2.2.
const SENTRY_ACTION_SHA = '49868acb6dff866ed9385e890c1ef9cc7b95d963';
const CHECKOUT_SHA = '11bd71901bbe5b1630ceea73d27597364c9af683';

function stateDir(home = os.homedir()) {
    return appDataDir(home);
}

function readState(home) {
    try { return JSON.parse(fs.readFileSync(path.join(stateDir(home), 'state.json'), 'utf8')); } catch (_e) { return { changes: [] }; }
}

function writeState(state, home) {
    const dir = stateDir(home);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'state.json');
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
}

function record(change, home) {
    const s = readState(home);
    s.changes = (s.changes || []).filter((c) => !(c.kind === change.kind && c.path === change.path));
    s.changes.push({ ...change, at: new Date().toISOString() });
    writeState(s, home);
}

function forget(kind, p, home) {
    const s = readState(home);
    s.changes = (s.changes || []).filter((c) => !(c.kind === kind && c.path === p));
    writeState(s, home);
}

/** Write a new file only: refuses if anything (file, folder or link) is already there. */
function createOnly(file, text, mode) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
    try { fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
}

function hookScript(sentryCmd) {
    return `#!/bin/sh
${HOOK_MARK}
# Checks the files you are about to commit for keys and passwords.
# Remove this check from the Xoras Sentry app, or delete this file.
# Skip it once with: git commit --no-verify
SENTRY=${shQuote(sentryCmd)}
if [ ! -x "$SENTRY" ]; then SENTRY="$(command -v xoras-sentry || true)"; fi
if [ -z "$SENTRY" ]; then
  echo "Xoras Sentry: the scanner was not found, so this commit was stopped." >&2
  echo "Open the Xoras Sentry app to fix it, or skip once with: git commit --no-verify" >&2
  exit 1
fi
"$SENTRY" . --delta --secrets-only --no-workflows --no-skills --no-supply-chain || {
  echo "" >&2
  echo "Xoras Sentry stopped this commit: the files above hold what looks like a key or password." >&2
  echo "Remove it (and rotate the key if it was real), or skip once with: git commit --no-verify" >&2
  exit 1
}
`;
}

function shQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

function installHook(repo, sentryCmd, home) {
    const hooksPath = run('git', ['config', '--get', 'core.hooksPath'], { cwd: repo });
    if (hooksPath) {
        return { status: 'skipped', reason: `This project manages its own commit checks (${hooksPath}). Add this line to them: xoras-sentry . --delta --secrets-only` };
    }
    const rel = run('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: repo });
    if (!rel) return { status: 'failed', reason: 'git could not read this project.' };
    const file = path.resolve(repo, rel);
    if (fs.existsSync(file) || isLink(file)) {
        const ours = safeRead(file).includes(HOOK_MARK);
        return ours ? { status: 'done', reason: 'Already added.', path: file } : { status: 'skipped', reason: 'This project already has a commit check, and we will not replace it.' };
    }
    try {
        createOnly(file, hookScript(sentryCmd), 0o755);
    } catch (e) {
        return { status: 'failed', reason: e.code === 'EEXIST' ? 'A commit check appeared while we were adding ours.' : e.message };
    }
    record({ kind: 'hook', path: file, repo }, home);
    return { status: 'done', path: file };
}

function workflowText() {
    return `${WORKFLOW_MARK}
# Scans every push and pull request for keys and passwords with Xoras Sentry.
name: Xoras Sentry
on:
  push:
  pull_request:
permissions:
  contents: read
jobs:
  sentry:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${CHECKOUT_SHA} # v4.2.2
      - uses: aoxendine3/xoras-sentry@${SENTRY_ACTION_SHA} # v2.0.0
        with:
          target_path: .
          fail_on_secrets: 'true'
`;
}

function addWorkflow(repo, home) {
    const file = path.join(repo, '.github', 'workflows', 'xoras-sentry.yml');
    if (fs.existsSync(file) || isLink(file)) {
        return safeRead(file).includes(WORKFLOW_MARK) ? { status: 'done', reason: 'Already added.', path: file } : { status: 'skipped', reason: 'A file named xoras-sentry.yml is already there.' };
    }
    try { createOnly(file, workflowText(), 0o644); } catch (e) { return { status: 'failed', reason: e.message }; }
    record({ kind: 'workflow', path: file, repo }, home);
    return { status: 'done', path: file, next: 'Review it, then commit and push it yourself.' };
}

function linkCli(sentryCmd, localBin, home) {
    const link = path.join(localBin, 'xoras-sentry');
    if (fs.existsSync(link) || isLink(link)) return { status: 'skipped', reason: `${link} is already there.` };
    fs.mkdirSync(localBin, { recursive: true });
    fs.symlinkSync(sentryCmd, link);
    record({ kind: 'cli', path: link, target: sentryCmd }, home);
    return { status: 'done', path: link };
}

function addPathLine(localBin, home = os.homedir()) {
    if (process.platform === 'win32') {
        return { status: 'skipped', reason: 'On Windows, run Install-Xoras-Sentry.ps1 to add xoras-sentry to User PATH.' };
    }
    const profileName = process.platform === 'darwin' ? '.zprofile' : '.profile';
    const file = path.join(home, profileName);
    const line = `export PATH="${localBin}:$PATH" ${ZPROFILE_MARK}`;
    const text = safeRead(file);
    if (text.includes(ZPROFILE_MARK)) return { status: 'done', reason: 'Already added.' };
    if (isLink(file)) return { status: 'skipped', reason: `~/${profileName} is a link; add this line yourself: ` + line };
    fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`, { mode: 0o644 });
    record({ kind: 'zprofile', path: file, line }, home);
    return { status: 'done', path: file };
}

/** Undo one recorded change. Only removes what we wrote, checked by its mark. */
function undo(change, home) {
    const { kind, path: p } = change;
    if (kind === 'hook' || kind === 'workflow') {
        const mark = kind === 'hook' ? HOOK_MARK : WORKFLOW_MARK;
        if (!fs.existsSync(p)) { forget(kind, p, home); return { status: 'done', reason: 'It was already gone.' }; }
        if (isLink(p) || !safeRead(p).includes(mark)) return { status: 'skipped', reason: 'The file was changed since we added it, so we left it alone.' };
        fs.unlinkSync(p);
    } else if (kind === 'cli') {
        if (isLink(p) && fs.readlinkSync(p) === change.target) fs.unlinkSync(p);
        else if (fs.existsSync(p)) return { status: 'skipped', reason: 'It now points somewhere else, so we left it alone.' };
    } else if (kind === 'zprofile') {
        const text = safeRead(p);
        if (text.includes(ZPROFILE_MARK)) fs.writeFileSync(p, text.split('\n').filter((l) => !l.includes(ZPROFILE_MARK)).join('\n'));
    } else return { status: 'failed', reason: 'Unknown change.' };
    forget(kind, p, home);
    return { status: 'done' };
}

function isLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch (_e) { return false; } }
function safeRead(p) { try { return fs.readFileSync(p, 'utf8'); } catch (_e) { return ''; } }

module.exports = { installHook, addWorkflow, linkCli, addPathLine, undo, readState, writeState, stateDir, hookScript, workflowText, HOOK_MARK, WORKFLOW_MARK };
