'use strict';
/**
 * Xoras Sentry app: the pieces of the Sentry family, what each one is in plain words,
 * whether this computer already has it, and a sealed install for the ones the user ticks.
 *
 * Sealed in, locked in, scoped in:
 *  - every download is pinned to one exact version and checked against a hash written
 *    here (npm sha512 integrity, pip --require-hashes, the GitHub CLI's published sha256);
 *  - everything we install goes into our own folder
 *    (~/Library/Application Support/Xoras Sentry/components/<name>/<version>),
 *    and a command is linked into ~/.local/bin only where no command of that name exists;
 *  - nothing installs without the user's click, and each install is recorded in
 *    state.json with its own uninstall.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { run, toolEnv } = require('./system.cjs');

// ---- pins (checked 2026-12-22 against the registries; change only on purpose) ----
const PINS = {
    cli: {
        version: '2.0.0',
        url: 'https://registry.npmjs.org/xoras-sentry/-/xoras-sentry-2.0.0.tgz',
        integrity: 'sha512-gHp3x6fMa46jxtK5/xHzhB1l/ro48j/8gWXTemWJYUIUKQ22/bwGk5fge9+TpYCIGoiqYn36iP2me464wp4/zA==',
        sha256: 'f511f80d79deb4d0af53c31dcfdeb30bd0f1490005219a4477310167a867c040',
        bytes: 1.0e6,
    },
    gh: {
        version: '2.107.0',
        url: 'https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_macOS_arm64.zip',
        sha256: '91e143fc21df77ec3130b7e68711f71075dd6aae330296f25fc8819a2f574fbe',
        bytes: 14294049,
    },
    agents: {
        version: '2.4.4',
        python: [3, 11], // pycparser 3.12 (a dependency of a dependency) needs 3.11 or newer
        // pip --require-hashes: every package pinned, every wheel hash listed (macOS wheels only).
        requirements: [
            ['xoras-agent-framework', '2.4.4', ['2d049664753752f2a6d279fa3abd54e3bfd10197ece66f2aea055f75f6edecde']],
            ['pyyaml', '6.0.5', null],
            ['cryptography', '51.0.1', null],
            ['cffi', '2.1.1', null],
            ['pycparser', '3.12', null],
        ],
        bytes: 9e6,
    },
};
// Filled from components.pins.json, written by tools that read PyPI (kept beside this file so the hashes are reviewable).
const PY_HASHES = require('./components.pins.json');
for (const r of PINS.agents.requirements) if (!r[2]) r[2] = PY_HASHES[r[0]];

function compDir(home) { return path.join(home, 'Library', 'Application Support', 'Xoras Sentry', 'components'); }

/** A command's version without running unknown code when we can avoid it. */
function cliVersionAt(bin) {
    let real;
    try { real = fs.realpathSync(bin); } catch (_e) { return null; }
    // An npm install: <prefix>/lib/node_modules/xoras-sentry/bin/xoras-sentry.cjs
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(real), '..', 'package.json'), 'utf8'));
        if (pkg.name === 'xoras-sentry' && pkg.version) return { version: pkg.version, from: 'npm', real };
    } catch (_e) { /* not an npm layout */ }
    if (/\.app\/Contents\/Resources\/xoras-sentry$/.test(real)) return { version: null, from: 'app', real };
    const out = run(bin, ['--version'], { timeout: 5000 });
    const m = out && out.match(/(\d+\.\d+\.\d+(?:-[\w.]+)?)/);
    return { version: m ? m[1] : null, from: 'other', real };
}

function loginPathFind(lp, name) {
    for (const d of lp) {
        const p = path.join(d, name);
        try { if (fs.existsSync(p)) return p; } catch (_e) { /* skip */ }
    }
    return null;
}

function pythonInfo(lp) {
    const bin = loginPathFind(lp, 'python3');
    if (!bin) return { installed: false };
    const v = run(bin, ['-c', 'import sys;print("%d.%d.%d"%sys.version_info[:3])'], { timeout: 8000 });
    if (!v) return { installed: false, path: bin, note: 'python3 is there but did not answer (on a new Mac it may first ask to install Apple’s developer tools).' };
    const [maj, min] = v.split('.').map(Number);
    return { installed: true, path: bin, version: v, fitsAgents: maj > PINS.agents.python[0] || (maj === PINS.agents.python[0] && min >= PINS.agents.python[1]) };
}

/** Whether a component we installed is still in place (its folder exists). */
function ours(state, id) { return (state.changes || []).find((c) => c.kind === 'component' && c.id === id) || null; }

/**
 * Everything the "What Sentry needs" step shows. `d` is system.detect(); `state` is state.json.
 * Each item: what it is (plain words), have/version/where, fits, recommended + why, and how it installs.
 */
function describe(d, state, opts = {}) {
    const lp = d.terminal.loginPath || [];
    const home = opts.home || os.homedir();
    const appVersion = opts.version || null;
    const items = [];

    // 1. The xoras-sentry command line
    const cliPath = d.terminal.existingCli;
    const cliInfo = cliPath ? cliVersionAt(cliPath) : null;
    const cliOurs = ours(state, 'cli');
    const npmOk = d.tools.node.installed && d.tools.npm && d.tools.npm.installed;
    items.push({
        id: 'cli',
        group: 'sentry',
        name: 'Sentry command line',
        command: 'xoras-sentry',
        what: 'Lets you type xoras-sentry in Terminal to scan any folder, and lets scripts and commit checks use Sentry. The app works without it.',
        have: !!(cliPath || cliOurs),
        version: cliInfo ? cliInfo.version : cliOurs ? cliOurs.version || appVersion : null,
        where: cliPath || (cliOurs && (cliOurs.link || cliOurs.path)) || null,
        source: cliInfo ? cliInfo.from : null,
        ours: !!cliOurs,
        offer: cliPath || cliOurs ? null : (npmOk
            ? { how: 'npm', label: `Install version ${PINS.cli.version} from npm`, detail: `One pinned download (about 1 MB), checked against its published sha512 fingerprint, installed into our own folder. Uses the Node.js already on this computer.` }
            : { how: 'app', label: 'Use the copy inside this app', detail: 'No download. Links the scanner this app already carries, so it updates when the app does.' }),
        fits: true,
        recommended: !cliPath && !cliOurs && d.tools.git.installed,
        why: cliOurs ? `Installed by Sentry${cliOurs.version ? `, version ${cliOurs.version}` : ''}. Remove it from the Results screen any time.` : cliPath
            ? `Already here${cliInfo && cliInfo.version ? `, version ${cliInfo.version}` : ''}${cliInfo && cliInfo.from === 'npm' ? ' (from npm)' : cliInfo && cliInfo.from === 'app' ? ' (linked to the Sentry app)' : ''}. Nothing to do.`
            : npmOk ? 'Handy for scripts and for scanning before you share code.' : 'Node.js is not on this computer, so we can link the copy inside this app instead of downloading.',
    });

    // 2. The Command Center
    items.push({
        id: 'command-center',
        group: 'sentry',
        name: 'Command Center',
        what: 'A bigger screen for people who want the details: a map of every file and finding, the full history timeline, which rules fired, and your GitHub checks. Opens in your web browser, on this computer only.',
        have: true,
        included: true,
        version: appVersion,
        fits: true,
        recommended: false,
        why: 'Built into this app. Nothing to download; open it from the Results screen whenever you like.',
    });

    // 3. The Xoras agent framework
    const py = d.tools.python || { installed: false };
    const agentsOurs = ours(state, 'agents');
    const agentsCmd = loginPathFind(lp, 'xoras');
    const pipShow = !agentsOurs && py.installed ? run(py.path, ['-m', 'pip', 'show', 'xoras-agent-framework'], { timeout: 10000 }) : null;
    const pipV = pipShow && (pipShow.match(/^Version:\s*(\S+)/m) || [])[1];
    items.push({
        id: 'agents',
        group: 'family',
        name: 'Xoras agent framework',
        command: 'xoras',
        what: 'For people who build AI agents in Python. It runs agents with a signed record of everything they did, can undo an agent’s changes, and checks agent code for risky calls and leaked keys before it runs. Most people do not need it to use Sentry.',
        have: !!(agentsOurs || pipV),
        version: agentsOurs ? PINS.agents.version : pipV || null,
        where: agentsOurs ? agentsOurs.path : pipV ? `Python ${py.version}` : agentsCmd,
        ours: !!agentsOurs,
        offer: agentsOurs || pipV ? null : { how: 'pip', label: `Install version ${PINS.agents.version} from PyPI`, detail: `Five pinned packages (about 9 MB), each checked against its published fingerprint (pip --require-hashes), installed into a private Python folder of ours so nothing else on this computer changes.` },
        fits: !!(py.installed && py.fitsAgents),
        recommended: false,
        why: agentsOurs ? `Installed by Sentry, version ${PINS.agents.version}, in its own Python folder. Remove it from the Results screen any time.` : pipV ? `Already here, version ${pipV}.`
            : !py.installed ? 'Needs Python 3.11 or newer, which is not on this computer.'
                : !py.fitsAgents ? `Needs Python 3.11 or newer; this computer has ${py.version}.`
                    : 'Optional. Only if you build agents in Python.',
    });

    // 4. The tools Sentry leans on
    items.push({
        id: 'git', group: 'tools', name: 'git',
        what: 'Keeps the history of your projects. Sentry uses it to read old commits and to add the commit check.',
        have: d.tools.git.installed, version: d.tools.git.version, fits: true,
        recommended: !d.tools.git.installed,
        offer: d.tools.git.installed ? null : { how: 'apple', label: 'Open Apple’s installer', detail: 'Apple’s Command Line Tools include git. Apple’s own window asks you to confirm, and downloads and checks it.' },
        why: d.tools.git.installed ? 'Already here.' : 'Needed for history scans and commit checks.',
    });
    items.push({
        id: 'node', group: 'tools', name: 'Node.js and npm',
        what: 'Runs JavaScript programs. Only needed to install the Sentry command line from npm; this app does not need it.',
        have: d.tools.node.installed, version: d.tools.node.version ? `${d.tools.node.version.replace(/^v/, '')}${d.tools.npm && d.tools.npm.version ? `, npm ${d.tools.npm.version}` : ''}` : null,
        fits: true, recommended: false,
        offer: d.tools.node.installed ? null : { how: 'link', url: 'https://nodejs.org/en/download', label: 'Get it from nodejs.org', detail: 'Opens the official download page in your browser.' },
        why: d.tools.node.installed ? 'Already here.' : 'Optional. Sentry works without it.',
    });
    items.push({
        id: 'python', group: 'tools', name: 'Python and pip',
        what: 'Runs Python programs. Only needed for the Xoras agent framework.',
        have: !!py.installed, version: py.version || null, where: py.path || null, fits: true, recommended: false,
        offer: py.installed ? null : { how: 'link', url: 'https://www.python.org/downloads/macos/', label: 'Get it from python.org', detail: 'Opens the official download page in your browser.' },
        why: py.installed ? (py.fitsAgents ? 'Already here.' : `Already here (${py.version}); the agent framework needs 3.11 or newer.`) : py.note || 'Optional. Sentry works without it.',
    });
    const ghOurs = ours(state, 'gh');
    items.push({
        id: 'gh', group: 'tools', name: 'GitHub command line',
        command: 'gh',
        what: 'Lets Sentry read your GitHub checks for the Command Center’s CI/CD view. You sign in to GitHub with it once.',
        have: !!(d.tools.gh.installed || ghOurs), version: d.tools.gh.version || (ghOurs ? PINS.gh.version : null), where: d.tools.gh.path || (ghOurs && (ghOurs.link || ghOurs.path)) || null,
        signedIn: d.tools.gh.signedIn, ours: !!ghOurs,
        offer: d.tools.gh.installed || ghOurs ? null : { how: 'zip', label: `Install version ${PINS.gh.version} from GitHub`, detail: `One pinned download (14 MB), checked against GitHub’s published sha256 fingerprint, installed into our own folder.` },
        fits: d.system.arch === 'arm64',
        recommended: !d.tools.gh.installed && !ghOurs && d.repos.some((r) => r.github),
        why: ghOurs ? `Installed by Sentry, version ${PINS.gh.version}. Sign in once: type gh auth login in Terminal.` : d.tools.gh.installed
            ? (d.tools.gh.signedIn ? 'Already here and signed in.' : 'Already here. To see your GitHub checks, sign in once: type gh auth login in Terminal.')
            : d.repos.some((r) => r.github) ? 'Some of your projects are on GitHub, so this shows their checks.' : 'Optional. Only for projects on GitHub.',
    });

    return items;
}

// ---------------- installing ----------------

/** Download to a file, reporting progress; follows up to 5 redirects; https only. */
function download(url, file, onProgress, redirects = 5) {
    return new Promise((resolve, reject) => {
        if (!/^https:\/\//.test(url)) { reject(new Error('Only secure (https) downloads are allowed.')); return; }
        const req = https.get(url, { headers: { 'User-Agent': 'xoras-sentry-app' }, timeout: 30000 }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
                res.resume();
                download(new URL(res.headers.location, url).toString(), file, onProgress, redirects - 1).then(resolve, reject);
                return;
            }
            if (res.statusCode !== 200) { res.resume(); reject(new Error(`The download failed (HTTP ${res.statusCode}).`)); return; }
            const total = Number(res.headers['content-length']) || 0;
            let done = 0;
            const out = fs.createWriteStream(file, { mode: 0o600 });
            res.on('data', (c) => { done += c.length; onProgress(done, total); });
            res.pipe(out);
            out.on('finish', () => out.close(() => resolve()));
            out.on('error', reject);
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(new Error('The download stalled. Check your internet connection and try again.')));
        req.on('error', reject);
    });
}

function hashFile(file, algo, enc = 'hex') {
    return crypto.createHash(algo).update(fs.readFileSync(file)).digest(enc);
}

function spawnP(cmd, args, opts = {}) {
    return new Promise((resolve) => {
        const c = spawn(cmd, args, { env: toolEnv(), stdio: ['ignore', 'pipe', 'pipe'], ...opts });
        let out = ''; let err = '';
        c.stdout.on('data', (d) => { if (out.length < 20000) out += d; });
        c.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
        c.on('error', (e) => resolve({ code: -1, out, err: e.message }));
        c.on('close', (code) => resolve({ code, out, err }));
    });
}

/** Link a command into ~/.local/bin only when nothing of that name is there. */
function linkCommand(name, target, localBin) {
    const link = path.join(localBin, name);
    let exists = false;
    try { fs.lstatSync(link); exists = true; } catch (_e) { /* free */ }
    if (exists) return { linked: false, reason: `${link} is already there, so we did not replace it.` };
    fs.mkdirSync(localBin, { recursive: true });
    fs.symlinkSync(target, link);
    return { linked: true, link };
}

function lastLine(s) { return String(s || '').replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').filter(Boolean).pop() || ''; }

/**
 * Install one component. `progress(pct, words)` is called as it goes.
 * Returns { status: 'done'|'failed'|'skipped', reason?, change? } — the change is what state.json records.
 */
async function install(id, ctx, progress) {
    const { home, localBin, sentryCmd, python, opts = {} } = ctx;
    const base = path.join(compDir(home), id);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), `xoras-sentry-${id}-`));
    try {
        if (id === 'cli') {
            if (opts.how === 'app') {
                progress(50, 'Linking the copy inside this app');
                const r = linkCommand('xoras-sentry', sentryCmd, localBin);
                if (!r.linked) return { status: 'skipped', reason: r.reason };
                progress(100, 'Linked');
                return { status: 'done', change: { kind: 'component', id, path: r.link, link: r.link, target: sentryCmd, how: 'app' } };
            }
            const pin = PINS.cli;
            const dir = path.join(base, pin.version);
            if (fs.existsSync(dir)) return { status: 'skipped', reason: `${dir} is already there.` };
            const tgz = path.join(work, 'xoras-sentry.tgz');
            progress(2, 'Downloading from npm');
            await download(ctx.urls && ctx.urls.cli || pin.url, tgz, (a, t) => progress(2 + Math.round(60 * a / (t || pin.bytes)), 'Downloading from npm'));
            progress(65, 'Checking its fingerprint');
            const got = 'sha512-' + hashFile(tgz, 'sha512', 'base64');
            if (got !== pin.integrity) return { status: 'failed', reason: 'The download did not match its published fingerprint, so we did not install it.' };
            progress(75, 'Installing into our folder');
            fs.mkdirSync(dir, { recursive: true });
            // --ignore-scripts: nothing in the package runs at install time. Sentry has no dependencies.
            const r = await spawnP(ctx.npm || 'npm', ['install', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', '--no-save', '--offline', tgz]);
            const bin = path.join(dir, 'node_modules', '.bin', 'xoras-sentry');
            if (r.code !== 0 || !fs.existsSync(bin)) { fs.rmSync(dir, { recursive: true, force: true }); return { status: 'failed', reason: `npm could not install it: ${lastLine(r.err)}` }; }
            const l = linkCommand('xoras-sentry', bin, localBin);
            progress(100, 'Installed');
            return { status: 'done', reason: l.linked ? null : l.reason, change: { kind: 'component', id, path: dir, link: l.linked ? l.link : null, target: bin, version: pin.version, how: 'npm', checked: pin.integrity } };
        }
        if (id === 'gh') {
            const pin = PINS.gh;
            const dir = path.join(base, pin.version);
            if (fs.existsSync(dir)) return { status: 'skipped', reason: `${dir} is already there.` };
            const zip = path.join(work, 'gh.zip');
            progress(2, 'Downloading from GitHub');
            await download(ctx.urls && ctx.urls.gh || pin.url, zip, (a, t) => progress(2 + Math.round(75 * a / (t || pin.bytes)), 'Downloading from GitHub'));
            progress(80, 'Checking its fingerprint');
            if (hashFile(zip, 'sha256') !== pin.sha256) return { status: 'failed', reason: 'The download did not match GitHub’s published fingerprint, so we did not install it.' };
            progress(88, 'Unpacking into our folder');
            const un = path.join(work, 'unzip');
            const r = await spawnP('/usr/bin/ditto', ['-x', '-k', zip, un]);
            const top = r.code === 0 ? fs.readdirSync(un).find((n) => n.startsWith('gh_')) : null;
            if (!top || !fs.existsSync(path.join(un, top, 'bin', 'gh'))) return { status: 'failed', reason: 'The download did not hold the gh program.' };
            fs.mkdirSync(base, { recursive: true });
            fs.renameSync(path.join(un, top), dir);
            const l = linkCommand('gh', path.join(dir, 'bin', 'gh'), localBin);
            progress(100, 'Installed');
            return { status: 'done', reason: l.linked ? 'Sign in once with: gh auth login' : l.reason, change: { kind: 'component', id, path: dir, link: l.linked ? l.link : null, target: path.join(dir, 'bin', 'gh'), version: pin.version, how: 'zip', checked: `sha256:${pin.sha256}` } };
        }
        if (id === 'agents') {
            const pin = PINS.agents;
            if (!python) return { status: 'failed', reason: 'Python 3.11 or newer is needed first.' };
            const dir = path.join(base, pin.version);
            if (fs.existsSync(dir)) return { status: 'skipped', reason: `${dir} is already there.` };
            progress(5, 'Making a private Python folder');
            let r = await spawnP(python, ['-m', 'venv', dir]);
            if (r.code !== 0) { fs.rmSync(dir, { recursive: true, force: true }); return { status: 'failed', reason: `Python could not make its folder: ${lastLine(r.err)}` }; }
            const req = path.join(work, 'requirements.txt');
            fs.writeFileSync(req, requirementsText());
            progress(20, 'Downloading and checking 5 packages');
            const pip = path.join(dir, 'bin', 'pip');
            const args = ['install', '--require-hashes', '--only-binary=:all:', '--no-deps', '--disable-pip-version-check', '--no-input', '-r', req];
            if (ctx.pipIndex) args.push('--index-url', ctx.pipIndex);
            const child = spawnP(pip, args);
            let pct = 20;
            const tick = setInterval(() => { pct = Math.min(90, pct + 3); progress(pct, 'Downloading and checking 5 packages'); }, 700);
            r = await child;
            clearInterval(tick);
            const xoras = path.join(dir, 'bin', 'xoras');
            if (r.code !== 0 || !fs.existsSync(xoras)) {
                fs.rmSync(dir, { recursive: true, force: true });
                const hashErr = /hash/i.test(r.err) ? 'A package did not match its published fingerprint, so nothing was installed.' : `pip could not install it: ${lastLine(r.err)}`;
                return { status: 'failed', reason: hashErr };
            }
            const l = linkCommand('xoras', xoras, localBin);
            progress(100, 'Installed');
            return { status: 'done', reason: l.linked ? null : l.reason, change: { kind: 'component', id, path: dir, link: l.linked ? l.link : null, target: xoras, version: pin.version, how: 'pip', checked: 'pip --require-hashes' } };
        }
        if (id === 'git') {
            progress(50, 'Opening Apple’s installer');
            const r = await spawnP('/usr/bin/xcode-select', ['--install']);
            progress(100, 'Apple’s installer is open');
            return r.code === 0
                ? { status: 'done', reason: 'Finish in Apple’s window. When it is done, open Sentry again.', change: { kind: 'component', id, path: '/Library/Developer/CommandLineTools', how: 'apple', note: 'Installed by Apple’s own installer; remove it from Terminal with: sudo rm -rf /Library/Developer/CommandLineTools' } }
                : { status: 'skipped', reason: lastLine(r.err) || 'Apple’s tools are already installed or the installer is already open.' };
        }
        return { status: 'failed', reason: 'This piece is not installed from here.' };
    } catch (e) {
        return { status: 'failed', reason: e.message };
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

function requirementsText() {
    return PINS.agents.requirements.map(([n, v, hs]) => `${n}==${v} ${hs.map((h) => `--hash=sha256:${h}`).join(' ')}`).join('\n') + '\n';
}

/** Remove one component we installed: its link (only if it still points at ours) and our folder. */
function uninstall(change, home) {
    if (change.how === 'apple') return { status: 'skipped', reason: change.note };
    // Check the folder is ours before touching anything, the link included.
    const root = compDir(home) + path.sep;
    if (change.how !== 'app' && !path.resolve(change.path).startsWith(root)) return { status: 'failed', reason: 'That folder is not ours, so we left it alone.' };
    if (change.link) {
        try {
            if (fs.lstatSync(change.link).isSymbolicLink() && fs.readlinkSync(change.link) === change.target) fs.unlinkSync(change.link);
        } catch (_e) { /* already gone */ }
    }
    if (change.how !== 'app') {
        fs.rmSync(change.path, { recursive: true, force: true });
        // Tidy the now-empty folder above it (components/<id>), never anything outside ours.
        const parent = path.dirname(path.resolve(change.path));
        if (parent.startsWith(root)) { try { fs.rmdirSync(parent); } catch (_e) { /* not empty */ } }
    }
    return { status: 'done' };
}

module.exports = { PINS, describe, install, uninstall, requirementsText, cliVersionAt, compDir, download, hashFile, linkCommand };
