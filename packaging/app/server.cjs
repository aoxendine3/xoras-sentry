'use strict';
/**
 * Xoras Sentry app: a local-only server for the setup and results screens.
 * Listens on 127.0.0.1 only, on a random port, and answers only requests that
 * carry this run's random token and the right Host, so other pages and other
 * machines cannot drive it.
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const system = require('./system.cjs');
const actions = require('./actions.cjs');
const components = require('./components.cjs');
const platform = require('./platform.cjs');

const REPO_URL = 'https://github.com/aoxendine3/xoras-sentry';
const STAR_REPO = 'aoxendine3/xoras-sentry';
// The only outside pages the app opens, by name, so a page can never ask it to open anything else.
const notices = require('./notices.cjs');
const LINKS = { repo: REPO_URL, team: notices.TEAM.url, feedback: `${REPO_URL}/issues/new?title=Feedback%3A%20`, node: 'https://nodejs.org/en/download', python: 'https://www.python.org/downloads/macos/' };

let UI_HTML;
try { UI_HTML = require('./ui/index.html'); } catch (_e) { UI_HTML = fs.readFileSync(path.join(__dirname, 'ui', 'index.html'), 'utf8'); }

/** How to run the scanner itself: this binary in the app, or the CLI script in development. */
function sentryCommand() {
    let isSea = false;
    try { isSea = require('node:sea').isSea(); } catch (_e) { /* older Node */ }
    if (isSea) return { cmd: process.execPath, pre: [], standalone: process.execPath };
    const script = path.resolve(__dirname, '../../bin/xoras-sentry.cjs');
    return { cmd: process.execPath, pre: [script], standalone: script };
}

/** Stop a scan and everything it started (git included): cross-platform process tree termination. */
function killGroup(child) {
    platform.killProcessTree(child);
}

function scanOne(target, history, opts = {}) {
    let child;
    const done = new Promise((resolve) => {
        const { cmd, pre } = sentryCommand();
        const custom = opts.scanCommand && opts.scanCommand(target);
        const [c, args] = custom || [cmd, [...pre, target, '--json', ...(history ? ['--history'] : [])]];
        child = spawn(c, args, { cwd: os.tmpdir(), env: system.toolEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        const out = [];
        let err = '';
        child.stdout.on('data', (d) => out.push(d));
        child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
        child.on('error', (e) => { err = e.message; });
        child.on('close', (_code, signal) => {
            if (child.stoppedByUser) { resolve({ target, name: path.basename(target), skipped: true, reason: 'Stopped by you.' }); return; }
            const text = Buffer.concat(out).toString('utf8');
            try {
                resolve(summarise(target, JSON.parse(text.slice(text.indexOf('{')))));
            } catch (_e) {
                // Ended from outside (Activity Monitor, kill): say so plainly, not as a failure of its own.
                if (signal) { resolve({ target, name: path.basename(target), skipped: true, reason: 'Stopped.' }); return; }
                resolve({ target, name: path.basename(target), error: (err.replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').pop()) || 'The scan stopped without a report.' });
            }
        });
    });
    return { child, done };
}

/**
 * How many files in a folder iCloud has moved off this Mac ("dataless": only a placeholder is here).
 * Reading one makes the reader wait for iCloud, which is how a scan can hang for hours.
 * Uses the file flags only; it never opens a file, so it never starts a download.
 */
function datalessProbe(dir) {
    if (process.platform !== 'darwin') {
        return Promise.resolve({ target: dir, dataless: 0, sample: [], partial: false });
    }
    return new Promise((resolve) => {
        const child = spawn('/usr/bin/find', [dir, '-flags', '+dataless'], { stdio: ['ignore', 'pipe', 'ignore'] });
        let n = 0; const sample = []; let buf = '';
        child.stdout.on('data', (d) => {
            buf += d;
            const lines = buf.split('\n'); buf = lines.pop();
            for (const l of lines) { if (!l) continue; n++; if (sample.length < 3) sample.push(path.relative(dir, l)); }
        });
        const t = setTimeout(() => child.kill('SIGKILL'), 15000);
        child.on('close', (_c, signal) => { clearTimeout(t); resolve({ target: dir, dataless: n, sample, partial: !!signal }); });
        child.on('error', () => { clearTimeout(t); resolve({ target: dir, dataless: 0, sample: [], partial: true }); });
    });
}

function scannerReceipt(r) {
    try {
        const { canonicalPayloadDigest, VERSION } = require('../../bin/xoras-sentry.cjs');
        return { schema: 'xoras.sentry.receipt.v2', version: VERSION, merkle_root_sha256: canonicalPayloadDigest(r), contentMerkleSha256: (r.stats && r.stats.contentMerkleSha256) || '' };
    } catch (_e) { return null; }
}

function summarise(target, r) {
    const f = r.findings || {};
    const pick = (x) => ({
        file: x.file, line: x.line, type: x.type, commit: x.commit || null,
        engine: x.engine || 'sentry', via: x.via || null,
        description: x.trace && (x.trace.description || (typeof x.trace === 'string' ? x.trace : null)) || (typeof x.trace === 'string' ? x.trace : null),
        context: x.trace && typeof x.trace === 'object' ? x.trace.context || null : null,
    });
    return {
        target,
        name: path.basename(target),
        files: r.stats && r.stats.filesScanned,
        bytes: r.stats && r.stats.bytesScanned,
        history: r.stats && r.stats.history ? r.stats.history : null,
        skippedByIgnore: ((r.stats && r.stats.gitleaksIgnore && r.stats.gitleaksIgnore.ignored.length) || 0) + ((r.stats && r.stats.historyGitleaksIgnore && r.stats.historyGitleaksIgnore.ignored.length) || 0),
        secrets: (f.hardcodedSecrets || []).map(pick),
        supplyChain: (f.supplyChainFindings || []).map(pick),
        workflows: (f.workflowFindings || []).map(pick),
        skills: (f.skillFindings || []).map(pick),
        schema: (f.schemaViolations || []).length,
        undocumented: (f.hallucinations || []).length,
        // The scanner's own signed-receipt digest (xoras.sentry.receipt.v2's merkle_root_sha256), so a
        // caller can record it; computed by the scanner's function, not a copy of it.
        scannerReceipt: scannerReceipt(r),
    };
}

function json(res, code, body) {
    const b = JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(b);
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let n = 0; const chunks = [];
        req.on('data', (d) => { n += d.length; if (n > 1e6) { reject(new Error('too large')); req.destroy(); } else chunks.push(d); });
        req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
        req.on('error', reject);
    });
}

/** Paths the screens may act on: inside the user's home folder, existing directories, no links. */
function allowedDir(p, home) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
    let real;
    try { real = fs.realpathSync(p); } catch (_e) { return null; }
    const h = fs.realpathSync(home);
    if (real !== h && !real.startsWith(h + path.sep)) return null;
    try { if (!fs.statSync(real).isDirectory()) return null; } catch (_e) { return null; }
    return real;
}

/** Existing file or directory strictly inside the user's home folder after resolving all symlinks and '..' segments. */
function allowedPath(p, home) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return null;
    const base = path.basename(p);
    if (base === '.' || base === '..') return null;
    let real;
    try { real = fs.realpathSync(p); } catch (_e) { return null; }
    const h = fs.realpathSync(home);
    if (real !== h && !real.startsWith(h + path.sep)) return null;
    return real;
}

/** The VS Code extension this app carries: a file in development, a sealed asset in the app. */
function extensionSource(opts) {
    if (opts.vsix === false) return null;
    let isSea = false;
    try { isSea = require('node:sea').isSea(); } catch (_e) { /* older Node */ }
    if (isSea) {
        try {
            const sea = require('node:sea');
            const meta = JSON.parse(sea.getAsset('vscode.json', 'utf8'));
            return { ...meta, read: () => Buffer.from(sea.getAsset('vscode.vsix')) };
        } catch (_e) { return null; }
    }
    const file = opts.vsix || (() => {
        const dist = path.resolve(__dirname, '../../dist');
        try { return path.join(dist, fs.readdirSync(dist).filter((f) => /^xoras-sentry-vscode-.*\.vsix$/.test(f)).sort().pop()); } catch (_e) { return null; }
    })();
    if (!file || !fs.existsSync(file) || !fs.existsSync(file + '.sha256')) return null;
    const sha256 = fs.readFileSync(file + '.sha256', 'utf8').split(/\s+/)[0];
    const ver = (path.basename(file).match(/-(\d+\.\d+\.\d+)/) || [])[1] || null;
    return { id: 'xoras.xoras-sentry', version: ver, sha256, read: () => fs.readFileSync(file) };
}

function installExtension(editor, ext, home) {
    return new Promise((resolve) => {
        if (!editor || !editor.cli) { resolve({ status: 'failed', reason: 'No editor command was found.' }); return; }
        if (!ext) { resolve({ status: 'failed', reason: 'This build of the app does not carry the extension.' }); return; }
        const bytes = ext.read();
        if (crypto.createHash('sha256').update(bytes).digest('hex') !== ext.sha256) { resolve({ status: 'failed', reason: 'The extension did not match its fingerprint, so we did not install it.' }); return; }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-vsix-'));
        const file = path.join(dir, 'xoras-sentry.vsix');
        fs.writeFileSync(file, bytes, { mode: 0o600 });
        execFile(editor.cli, ['--install-extension', file, '--force'], { timeout: 120000, env: system.toolEnv() }, (err, _out, stderr) => {
            fs.rmSync(dir, { recursive: true, force: true });
            if (err) { resolve({ status: 'failed', reason: `${editor.name} could not add it: ${String(stderr || err.message).trim().split('\n').pop()}` }); return; }
            const change = { kind: 'extension', path: `${editor.name}: ${ext.id}`, editor: editor.name, cli: editor.cli, id: ext.id, version: ext.version, checked: `sha256:${ext.sha256}` };
            const st = actions.readState(home);
            st.changes = (st.changes || []).filter((c) => !(c.kind === change.kind && c.path === change.path));
            st.changes.push({ ...change, at: new Date().toISOString() });
            actions.writeState(st, home);
            resolve({ status: 'done', path: change.path, next: `Restart ${editor.name} if it is open.` });
        });
    });
}

function uninstallExtension(change) {
    return new Promise((resolve) => {
        execFile(change.cli, ['--uninstall-extension', change.id], { timeout: 120000, env: system.toolEnv() }, (err, _o, stderr) => {
            if (err && !/not installed/i.test(String(stderr))) resolve({ status: 'failed', reason: String(stderr || err.message).trim().split('\n').pop() });
            else resolve({ status: 'done' });
        });
    });
}

function createServer(opts = {}) {
    const home = opts.home || os.homedir();
    const token = crypto.randomBytes(24).toString('hex');
    let last = null; // last system check, so set-up acts only on projects it found
    const ext = extensionSource(opts);
    const runs = new Map(); // scan run id -> { skip:Set, current:{ target, child } }
    let commandCenter = null;
    const openUrl = opts.openUrl || ((u) => platform.openBrowser(u));
    const gh = opts.gh || 'gh';
    const localBin = () => (last && last.terminal.localBin) || path.join(home, '.local', 'bin');

    function stopAll() {
        for (const run of runs.values()) { run.all = true; if (run.current) { run.current.child.stoppedByUser = true; killGroup(run.current.child); } }
        if (commandCenter) commandCenter.stopAll();
    }
    const server = http.createServer(async (req, res) => {
        const host = req.headers.host || '';
        const port = server.address() && server.address().port;
        if (host !== `127.0.0.1:${port}`) { res.writeHead(421); res.end(); return; }
        const url = new URL(req.url, `http://${host}`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        if (req.method === 'GET' && url.pathname === '/') {
            if (url.searchParams.get('t') !== token) { res.writeHead(403); res.end('Open Xoras Sentry from its app.'); return; }
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
                'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            });
            res.end(UI_HTML);
            return;
        }
        if (!url.pathname.startsWith('/api/')) { res.writeHead(404); res.end(); return; }
        const given = Buffer.from(String(req.headers['x-sentry-token'] || ''));
        const want = Buffer.from(token);
        if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) { json(res, 403, { error: 'Not allowed.' }); return; }
        try {
            if (req.method === 'GET' && url.pathname === '/api/system') {
                last = await system.detect({ home, hide: opts.hideCommands, extension: ext ? { id: ext.id, version: ext.version } : null });
                const st = actions.readState(home);
                json(res, 200, {
                    ...last, plan: system.plan(last), components: components.describe(last, st, { home, version: opts.version }),
                    changes: st.changes || [], onboarded: !!st.onboarded, lastScan: st.lastScan || null, version: opts.version || null,
                    star: st.star || null, welcomed: (st.welcome || {}).version === notices.WELCOME_VERSION, noteDue: notices.noteDue(st), team: notices.TEAM.items, canStar: !!(last.tools.gh.installed && last.tools.gh.signedIn),
                });
                return;
            }
            if (req.method !== 'POST') { json(res, 405, { error: 'Not allowed.' }); return; }
            if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') { json(res, 415, { error: 'JSON only.' }); return; }
            const body = await readBody(req);
            if (url.pathname === '/api/precheck') {
                const targets = (Array.isArray(body.paths) ? body.paths : []).map((p) => allowedDir(p, home)).filter(Boolean);
                const probe = opts.datalessProbe || datalessProbe;
                json(res, 200, { results: await Promise.all(targets.map((t) => probe(t))) });
                return;
            }
            if (url.pathname === '/api/scan') {
                const targets = (Array.isArray(body.paths) ? body.paths : []).map((p) => allowedDir(p, home)).filter(Boolean);
                if (!targets.length) { json(res, 400, { error: 'Pick at least one folder inside your home folder.' }); return; }
                const id = crypto.randomBytes(8).toString('hex');
                const run = { skip: new Set(), current: null, all: false };
                runs.set(id, run);
                // The window went away mid-scan: stop what is running rather than leave it behind.
                res.on('close', () => { if (!res.writableEnded) { run.all = true; if (run.current) { run.current.child.stoppedByUser = true; killGroup(run.current.child); } } });
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
                res.write(JSON.stringify({ run: id, queue: targets }) + '\n');
                const all = [];
                for (const t of targets) {
                    if (run.all || run.skip.has(t)) {
                        const r = { target: t, name: path.basename(t), skipped: true, reason: 'Skipped by you.', ms: 0 };
                        all.push(r); res.write(JSON.stringify({ result: r }) + '\n');
                        continue;
                    }
                    res.write(JSON.stringify({ started: t }) + '\n');
                    const t0 = Date.now();
                    const job = scanOne(t, !!body.history, opts);
                    run.current = { target: t, child: job.child };
                    const r = { ...(await job.done), ms: Date.now() - t0 };
                    run.current = null;
                    all.push(r);
                    if (!res.destroyed) res.write(JSON.stringify({ result: r }) + '\n');
                }
                runs.delete(id);
                // Keep the last results (already redacted) so the app opens on them next time.
                const st = actions.readState(home); st.lastScan = { at: new Date().toISOString(), history: !!body.history, results: all }; actions.writeState(st, home);
                if (!res.destroyed) res.end(JSON.stringify({ done: true }) + '\n');
                return;
            }
            if (url.pathname === '/api/scan/stop') {
                const run = runs.get(String(body.run || ''));
                if (!run) { json(res, 200, { status: 'done', reason: 'That scan has already finished.' }); return; }
                if (body.all) run.all = true;
                else if (typeof body.target === 'string') run.skip.add(body.target);
                if (run.current && (body.all || run.current.target === body.target)) { run.current.child.stoppedByUser = true; killGroup(run.current.child); }
                json(res, 200, { status: 'done' });
                return;
            }
            if (url.pathname === '/api/setup') {
                if (!last) last = await system.detect({ home, hide: opts.hideCommands, extension: ext ? { id: ext.id, version: ext.version } : null });
                const known = new Set(last.repos.map((r) => r.path));
                const sentryCmd = opts.sentryPath || sentryCommand().standalone;
                const results = [];
                for (const repo of body.hooks || []) {
                    results.push({ kind: 'hook', repo, ...(known.has(repo) ? actions.installHook(repo, sentryCmd, home) : { status: 'failed', reason: 'Not a project we found.' }) });
                }
                for (const repo of body.workflows || []) {
                    results.push({ kind: 'workflow', repo, ...(known.has(repo) ? actions.addWorkflow(repo, home) : { status: 'failed', reason: 'Not a project we found.' }) });
                }
                if (body.editor) {
                    results.push({ kind: 'extension', ...(await installExtension(last.tools.editor, ext, home)) });
                }
                json(res, 200, { results });
                return;
            }
            if (url.pathname === '/api/undo') {
                const st = actions.readState(home);
                const c = (st.changes || []).find((x) => x.kind === body.kind && x.path === body.path);
                if (!c) { json(res, 200, { status: 'failed', reason: 'No such change.' }); return; }
                if (c.kind === 'extension' || c.kind === 'component') {
                    const r = c.kind === 'extension' ? await uninstallExtension(c) : components.uninstall(c, home);
                    if (r.status === 'done') { const s2 = actions.readState(home); s2.changes = s2.changes.filter((x) => !(x.kind === c.kind && x.path === c.path)); actions.writeState(s2, home); }
                    json(res, 200, r);
                    return;
                }
                json(res, 200, actions.undo(c, home));
                return;
            }
            if (url.pathname === '/api/install') {
                // Installs only the pieces the user ticked, one at a time, with progress for each.
                if (!last) last = await system.detect({ home, hide: opts.hideCommands, extension: ext ? { id: ext.id, version: ext.version } : null });
                const st0 = actions.readState(home);
                const offered = new Map(components.describe(last, st0, { home }).filter((c) => c.offer && c.fits).map((c) => [c.id, c]));
                const picks = (Array.isArray(body.items) ? body.items : []).filter((x) => x && offered.has(x.id));
                if (!picks.length) { json(res, 400, { error: 'Tick at least one piece to install.' }); return; }
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
                const ctx = {
                    home, localBin: localBin(), sentryCmd: opts.sentryPath || sentryCommand().standalone,
                    python: last.tools.python && last.tools.python.path, urls: opts.componentUrls, pipIndex: opts.pipIndex,
                };
                for (const p of picks) {
                    const comp = offered.get(p.id);
                    const how = comp.offer.how;
                    if (how === 'link') { res.write(JSON.stringify({ id: p.id, done: { status: 'skipped', reason: 'Opened the download page.' } }) + '\n'); await openUrl(LINKS[p.id]); continue; }
                    let lastPct = -1;
                    const r = await components.install(p.id, { ...ctx, opts: { how } }, (pct, words) => {
                        if (pct !== lastPct && !res.destroyed) { lastPct = pct; res.write(JSON.stringify({ id: p.id, pct, words }) + '\n'); }
                    });
                    if (r.change) {
                        const st = actions.readState(home);
                        st.changes = (st.changes || []).filter((c) => !(c.kind === 'component' && c.id === p.id));
                        st.changes.push({ ...r.change, at: new Date().toISOString() });
                        actions.writeState(st, home);
                    }
                    if (!res.destroyed) res.write(JSON.stringify({ id: p.id, done: { status: r.status, reason: r.reason || null } }) + '\n');
                }
                // If a command was linked into ~/.local/bin and Terminal cannot see that folder, add the one PATH line (recorded, undoable).
                const linked = actions.readState(home).changes.some((c) => c.kind === 'component' && c.link);
                if (linked && !last.terminal.localBinOnPath) {
                    const z = actions.addPathLine(localBin(), home);
                    if (!res.destroyed) res.write(JSON.stringify({ id: 'zprofile', done: { status: z.status, reason: z.status === 'done' && !z.reason ? 'Added one line to ~/.zprofile so Terminal finds these commands. Open a new Terminal window to use them.' : z.reason || null } }) + '\n');
                }
                if (!res.destroyed) res.end(JSON.stringify({ finished: true }) + '\n');
                return;
            }
            if (url.pathname === '/api/open-link') {
                if (!LINKS[body.id]) { json(res, 400, { error: 'Not allowed.' }); return; }
                await openUrl(LINKS[body.id]);
                json(res, 200, { ok: true });
                return;
            }
            if (url.pathname === '/api/welcome') {
                const st = actions.readState(home);
                st.welcome = { version: notices.WELCOME_VERSION, at: new Date().toISOString() };
                actions.writeState(st, home);
                json(res, 200, { ok: true });
                return;
            }
            if (url.pathname === '/api/note') {
                // The weekly note went on screen: the next one is a week from now, whatever they pressed.
                const st = actions.readState(home);
                st.note = { shownAt: new Date().toISOString() };
                actions.writeState(st, home);
                json(res, 200, { ok: true });
                return;
            }
            if (url.pathname === '/api/star') {
                // Starring uses the user's own GitHub sign-in, and only after they said yes to exactly that.
                const st = actions.readState(home);
                if (body.action === 'open') { await openUrl(REPO_URL); st.star = { answer: 'opened', at: new Date().toISOString() }; }
                else if (body.action === 'dismiss') st.star = { answer: 'dismissed', at: new Date().toISOString() };
                else if (body.action === 'star') {
                    if (body.consent !== `star ${STAR_REPO}`) { json(res, 400, { error: 'Starring needs your yes first.' }); return; }
                    const r = await new Promise((resolve) => execFile(gh, ['api', '-X', 'PUT', `user/starred/${STAR_REPO}`], { timeout: 20000, env: system.toolEnv() }, (err, _o, e) => resolve(err ? String(e || err.message).trim().split('\n').pop() : null)));
                    if (r) { json(res, 200, { status: 'failed', reason: `GitHub said: ${r}` }); return; }
                    st.star = { answer: 'starred', at: new Date().toISOString() };
                } else { json(res, 400, { error: 'Unknown.' }); return; }
                actions.writeState(st, home);
                json(res, 200, { status: 'done', star: st.star });
                return;
            }
            if (url.pathname === '/api/command-center') {
                if (!commandCenter) {
                    const { createCommandCenter } = require('./command_center.cjs');
                    // Start on the project that needs attention: the first with a finding, else the first one scanned.
                    const scanned = ((actions.readState(home).lastScan || {}).results || []).filter((r) => !r.skipped && !r.error);
                    const pick = scanned.find((r) => r.secrets && r.secrets.length) || scanned[0];
                    const defaultTarget = pick ? pick.target : (last && last.repos[0] ? last.repos[0].path : home);
                    commandCenter = createCommandCenter({ home, version: opts.version, defaultTarget, openTeam: () => openUrl(LINKS.team) });
                    commandCenter.url = await commandCenter.listen();
                }
                await openUrl(commandCenter.url);
                json(res, 200, { ok: true });
                return;
            }
            if (url.pathname === '/api/finish') {
                const st = actions.readState(home); st.onboarded = true; actions.writeState(st, home);
                json(res, 200, { ok: true });
                return;
            }
            if (url.pathname === '/api/pick-folder') {
                const picked = await platform.pickFolder(home, allowedDir);
                json(res, 200, picked);
                return;
            }
            if (url.pathname === '/api/reveal') {
                const safeTarget = allowedPath(body.path, home);
                if (!safeTarget) { json(res, 400, { error: 'Not allowed.' }); return; }
                await platform.revealPath(safeTarget);
                json(res, 200, { ok: true });
                return;
            }
            json(res, 404, { error: 'Unknown.' });
        } catch (e) {
            if (!res.headersSent) json(res, 500, { error: e.message });
            else res.end();
        }
    });
    return {
        server, token, stopAll,
        close: () => { stopAll(); if (commandCenter) commandCenter.close(); server.close(); },
        listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/?t=${token}`))),
    };
}

module.exports = { createServer, summarise, allowedDir, allowedPath, datalessProbe, killGroup, scanOne };
