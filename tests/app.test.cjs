'use strict';
// The packaged app: setup options, opt-in changes that never overwrite and can be undone,
// a local server that only answers its own window, and scans that never change files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync, spawnSync } = require('child_process');
const system = require('../packaging/app/system.cjs');
const actions = require('../packaging/app/actions.cjs');
const { createServer, allowedDir } = require('../packaging/app/server.cjs');

const BIN = path.resolve(__dirname, '../bin/xoras-sentry.cjs');
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, stdio: 'pipe' });
const fakeKey = () => 'sk_live_' + Array.from({ length: 32 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[Math.floor(Math.random() * 56)]).join('');

function home() {
    const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-app-')));
    for (const r of ['api', 'web', 'managed']) {
        const d = path.join(h, 'Developer', r);
        fs.mkdirSync(d, { recursive: true });
        git(d, 'init', '-q');
        fs.writeFileSync(path.join(d, 'README.md'), '# ' + r);
    }
    git(path.join(h, 'Developer', 'api'), 'remote', 'add', 'origin', 'git@github.com:example/api.git');
    git(path.join(h, 'Developer', 'managed'), 'config', 'core.hooksPath', '.husky');
    return h;
}

test('the Mac check finds projects and recommends what fits', async () => {
    const h = home();
    try {
        const d = await system.detect({ home: h });
        assert.deepStrictEqual(d.repos.map((r) => r.name), ['api', 'managed', 'web']);
        const api = d.repos.find((r) => r.name === 'api');
        assert.strictEqual(api.github, 'example/api');
        assert.strictEqual(d.repos.find((r) => r.name === 'managed').hook, 'managed');
        const p = system.plan(d);
        const opt = (id) => p.options.find((o) => o.id === id);
        assert.ok(opt('scan').recommended);
        assert.deepStrictEqual(opt('hooks').repos.map((x) => path.basename(x)).sort(), ['api', 'web'], 'a project with its own hook manager is not offered');
        assert.deepStrictEqual(opt('github').repos.map((x) => path.basename(x)), ['api']);
        assert.strictEqual(opt('editor').fits, false);
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('the commit check is added, stops a key, never overwrites, and undoes cleanly', () => {
    const h = home();
    try {
        const repo = path.join(h, 'Developer', 'web');
        const r = actions.installHook(repo, BIN, h);
        assert.strictEqual(r.status, 'done');
        assert.strictEqual(actions.installHook(repo, BIN, h).reason, 'Already added.');
        fs.writeFileSync(path.join(repo, 'ok.txt'), 'fine\n');
        git(repo, 'add', 'ok.txt');
        assert.strictEqual(spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'ok'], { cwd: repo }).status, 0, 'a clean commit goes through');
        fs.writeFileSync(path.join(repo, 'pay.js'), `const k = "${fakeKey()}";\n`);
        git(repo, 'add', 'pay.js');
        const blocked = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'leak'], { cwd: repo, encoding: 'utf8' });
        assert.strictEqual(blocked.status, 1, 'a commit with a key is stopped');
        assert.match(blocked.stderr, /Xoras Sentry stopped this commit/);
        // someone else's hook is never replaced
        const other = path.join(h, 'Developer', 'api');
        fs.writeFileSync(path.join(other, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho mine\n', { mode: 0o755 });
        assert.strictEqual(actions.installHook(other, BIN, h).status, 'skipped');
        assert.strictEqual(fs.readFileSync(path.join(other, '.git', 'hooks', 'pre-commit'), 'utf8'), '#!/bin/sh\necho mine\n');
        assert.strictEqual(actions.installHook(path.join(h, 'Developer', 'managed'), BIN, h).status, 'skipped');
        // undo removes only our file, and leaves an edited one alone
        const change = actions.readState(h).changes.find((c) => c.kind === 'hook');
        assert.strictEqual(actions.undo(change, h).status, 'done');
        assert.ok(!fs.existsSync(r.path));
        actions.installHook(repo, BIN, h);
        fs.writeFileSync(r.path, '#!/bin/sh\necho edited by hand\n');
        assert.strictEqual(actions.undo(actions.readState(h).changes.find((c) => c.kind === 'hook'), h).status, 'skipped');
        assert.ok(fs.existsSync(r.path));
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('the workflow file is pinned to full commit SHAs and is never written over a link', () => {
    const h = home();
    try {
        const repo = path.join(h, 'Developer', 'api');
        const text = actions.workflowText();
        for (const m of text.matchAll(/uses:\s*(\S+)@(\S+)/g)) assert.match(m[2], /^[0-9a-f]{40}$/, `${m[1]} is pinned`);
        assert.match(text, /permissions:\n\s+contents: read/);
        fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
        fs.symlinkSync('/etc/hosts', path.join(repo, '.github', 'workflows', 'xoras-sentry.yml'));
        assert.strictEqual(actions.addWorkflow(repo, h).status, 'skipped');
        fs.unlinkSync(path.join(repo, '.github', 'workflows', 'xoras-sentry.yml'));
        assert.strictEqual(actions.addWorkflow(repo, h).status, 'done');
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

function request(port, opts, body) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, ...opts }, (res) => {
            let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve({ code: res.statusCode, body: s }));
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

test('the local server answers only its own window', async () => {
    const h = home();
    const s = createServer({ home: h });
    const url = new URL(await s.listen());
    const port = Number(url.port);
    try {
        assert.strictEqual((await request(port, { path: `/?t=${s.token}` })).code, 200);
        assert.strictEqual((await request(port, { path: '/?t=wrong' })).code, 403);
        assert.strictEqual((await request(port, { path: '/api/system' })).code, 403, 'no token');
        assert.strictEqual((await request(port, { path: `/?t=${s.token}`, headers: { Host: 'evil.example:' + port } })).code, 421, 'DNS rebinding refused');
        const ok = await request(port, { path: '/api/system', headers: { 'X-Sentry-Token': s.token } });
        assert.strictEqual(JSON.parse(ok.body).repos.length, 3);
        const outside = await request(port, { method: 'POST', path: '/api/scan', headers: { 'X-Sentry-Token': s.token, 'Content-Type': 'application/json' } }, JSON.stringify({ paths: ['/etc'] }));
        assert.strictEqual(outside.code, 400, 'folders outside home are refused');
        const form = await request(port, { method: 'POST', path: '/api/scan', headers: { 'X-Sentry-Token': s.token, 'Content-Type': 'text/plain' } }, '{}');
        assert.strictEqual(form.code, 415);
        const fake = await request(port, { method: 'POST', path: '/api/setup', headers: { 'X-Sentry-Token': s.token, 'Content-Type': 'application/json' } }, JSON.stringify({ hooks: ['/tmp'] }));
        assert.strictEqual(JSON.parse(fake.body).results[0].status, 'failed', 'setup acts only on projects the check found');
        assert.strictEqual(allowedDir(path.join(h, '..'), h), null);
    } finally { s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('a scan from the app reports findings without the secret and changes nothing', async () => {
    const h = home();
    const s = createServer({ home: h });
    const url = new URL(await s.listen());
    try {
        const repo = path.join(h, 'Developer', 'web');
        const key = fakeKey();
        fs.writeFileSync(path.join(repo, 'config.js'), `module.exports = { stripe: "${key}" };\n`);
        fs.writeFileSync(path.join(repo, 'snapshot-12345.json'), '{"mine":true}');
        const before = fs.readdirSync(repo).sort();
        const r = await request(Number(url.port), { method: 'POST', path: '/api/scan', headers: { 'X-Sentry-Token': s.token, 'Content-Type': 'application/json' } }, JSON.stringify({ paths: [repo] }));
        const result = r.body.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.result).result;
        assert.ok(result.secrets.some((f) => f.file === 'config.js'), 'the key is found');
        assert.ok(!r.body.includes(key), 'the key itself is never sent to the window');
        assert.deepStrictEqual(fs.readdirSync(repo).sort(), before, 'the scan created or deleted nothing');
        assert.ok(!JSON.stringify(actions.readState(h).lastScan).includes(key), 'saved results hold no secret');
    } finally { s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

// ── What Sentry needs, Stop/Skip, the iCloud check, the star prompt, the Command Center, the editor extension ──
const components = require('../packaging/app/components.cjs');
const { datalessProbe } = require('../packaging/app/server.cjs');
const api = (port, token, p, body) => request(port, { method: 'POST', path: p, headers: { 'X-Sentry-Token': token, 'Content-Type': 'application/json' } }, JSON.stringify(body));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_e) { return false; } };
const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return fn(); };

test('every download is pinned: exact versions and a hash for each one', () => {
    assert.strictEqual(components.PINS.cli.version, '2.0.0');
    assert.match(components.PINS.cli.integrity, /^sha512-[A-Za-z0-9+/=]{80,}$/);
    assert.match(components.PINS.gh.sha256, /^[0-9a-f]{64}$/);
    const req = components.requirementsText().trim().split('\n');
    assert.ok(req.some((l) => l.startsWith('xoras-agent-framework==2.4.4 ')), 'the framework is pinned to 2.4.4');
    for (const l of req) {
        assert.match(l, /^[a-z0-9-]+==[0-9.]+ (--hash=sha256:[0-9a-f]{64} ?)+$/, `pinned with hashes: ${l.split(' ')[0]}`);
    }
});

test('the needs list says what is here, what fits this Mac, and offers only real installs', async () => {
    const h = home();
    try {
        const d = await system.detect({ home: h });
        const byId = (list) => Object.fromEntries(list.map((c) => [c.id, c]));
        d.tools.python = { installed: true, path: '/usr/bin/python3', version: '3.9.6', fitsAgents: false };
        let c = byId(components.describe(d, {}, { home: h }));
        assert.deepStrictEqual(Object.keys(c).sort(), ['agents', 'cli', 'command-center', 'gh', 'git', 'node', 'python']);
        assert.strictEqual(c.agents.fits, false, 'the agent framework needs Python 3.11 or newer');
        assert.match(c.agents.why, /3\.11/);
        for (const x of Object.values(c)) for (const k of ['what', 'why', 'name']) assert.ok(x[k], `${x.id} has ${k}`);
        d.tools.python = { installed: true, path: '/usr/bin/python3', version: '3.12.1', fitsAgents: true };
        c = byId(components.describe(d, {}, { home: h }));
        assert.strictEqual(c.agents.fits, true);
        assert.strictEqual(c.gh.fits, d.system.arch === 'arm64');
        // Something we installed counts as here, and can be removed.
        const ours = { changes: [{ kind: 'component', id: 'gh', version: '2.107.0', path: path.join(components.compDir(h), 'gh', '2.107.0') }] };
        assert.strictEqual(byId(components.describe(d, ours, { home: h })).gh.have, true);
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('remove takes away only what we installed: our link and our folder', () => {
    const h = home();
    try {
        const dir = path.join(components.compDir(h), 'gh', '2.107.0');
        fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'bin', 'gh'), '#!/bin/sh\n');
        const bin = path.join(h, '.local', 'bin'); fs.mkdirSync(bin, { recursive: true });
        fs.symlinkSync(path.join(dir, 'bin', 'gh'), path.join(bin, 'gh'));
        const change = { kind: 'component', id: 'gh', how: 'zip', path: dir, link: path.join(bin, 'gh'), target: path.join(dir, 'bin', 'gh') };
        assert.strictEqual(components.uninstall({ ...change, path: path.join(h, 'Developer') }, h).status, 'failed', 'a folder outside ours is left alone');
        assert.ok(fs.existsSync(path.join(h, 'Developer', 'api')));
        // A link that now points somewhere else is not ours any more.
        fs.unlinkSync(change.link); fs.symlinkSync('/usr/bin/true', change.link);
        assert.strictEqual(components.uninstall(change, h).status, 'done');
        assert.strictEqual(fs.readlinkSync(change.link), '/usr/bin/true', 'someone else\'s link is kept');
        assert.ok(!fs.existsSync(dir) && !fs.existsSync(path.dirname(dir)), 'our folder and its empty parent are gone');
    } finally { fs.rmSync(h, { recursive: true, force: true }); }
});

test('Stop ends a stuck scan and everything it started; Skip passes over a waiting one', async () => {
    const h = home();
    const pidFile = path.join(h, 'pids');
    const stuck = path.join(h, 'Developer', 'api');
    const s = createServer({
        home: h, vsix: false,
        // A scan that never ends, with a child of its own: Stop must end the whole group.
        scanCommand: (t) => (t === stuck ? ['/bin/sh', ['-c', `sleep 600 & echo $! >> "${pidFile}"; echo $$ >> "${pidFile}"; wait`]] : null),
    });
    const port = Number(new URL(await s.listen()).port);
    try {
        const web = path.join(h, 'Developer', 'web');
        const events = [];
        const done = new Promise((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/scan', headers: { 'X-Sentry-Token': s.token, 'Content-Type': 'application/json' } }, (res) => {
                let buf = '';
                res.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { events.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
                res.on('end', resolve);
            });
            req.on('error', reject);
            req.end(JSON.stringify({ paths: [stuck, web] }));
        });
        assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim().split('\n').length === 2), 'the stuck scan started');
        const pids = fs.readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
        assert.ok(pids.every(alive));
        const run = events.find((e) => e.run).run;
        await api(port, s.token, '/api/scan/stop', { run, target: web }); // skip the one still waiting
        await api(port, s.token, '/api/scan/stop', { run, target: stuck }); // stop the stuck one
        await done;
        assert.ok(await waitFor(() => !pids.some(alive)), 'the scan and its child are both gone');
        const results = events.filter((e) => e.result).map((e) => e.result);
        assert.deepStrictEqual(results.map((r) => [path.basename(r.target), r.skipped, r.reason]), [['api', true, 'Stopped by you.'], ['web', true, 'Skipped by you.']]);
    } finally { s.stopAll(); s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('the iCloud check reads only file flags and counts files not on this Mac', async () => {
    const h = home();
    const s = createServer({ home: h, vsix: false });
    const port = Number(new URL(await s.listen()).port);
    try {
        const local = await datalessProbe(path.join(h, 'Developer', 'web'));
        assert.strictEqual(local.dataless, 0, 'ordinary files are on this Mac');
        const r = JSON.parse((await api(port, s.token, '/api/precheck', { paths: [path.join(h, 'Developer', 'web'), '/etc'] })).body);
        assert.strictEqual(r.results.length, 1, 'folders outside home are not looked at');
        assert.deepStrictEqual(Object.keys(r.results[0]).sort(), ['dataless', 'partial', 'sample', 'target']);
    } finally { s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('the star prompt never stars without a yes, and remembers the answer', async () => {
    const h = home();
    const log = path.join(h, 'gh.log');
    const gh = path.join(h, 'fake-gh');
    fs.writeFileSync(gh, `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
    const opened = [];
    const s = createServer({ home: h, vsix: false, gh, openUrl: async (u) => { opened.push(u); } });
    const port = Number(new URL(await s.listen()).port);
    try {
        for (const consent of [undefined, 'yes', 'star someone/else']) {
            assert.strictEqual((await api(port, s.token, '/api/star', { action: 'star', consent })).code, 400);
        }
        assert.ok(!fs.existsSync(log), 'gh was never called');
        assert.strictEqual(JSON.parse((await api(port, s.token, '/api/star', { action: 'open' })).body).star.answer, 'opened');
        assert.deepStrictEqual(opened, ['https://github.com/aoxendine3/xoras-sentry']);
        assert.strictEqual(JSON.parse((await api(port, s.token, '/api/star', { action: 'star', consent: 'star aoxendine3/xoras-sentry' })).body).star.answer, 'starred');
        assert.strictEqual(fs.readFileSync(log, 'utf8').trim(), 'api -X PUT user/starred/aoxendine3/xoras-sentry', 'one call, to star one repo');
        assert.strictEqual(actions.readState(h).star.answer, 'starred');
        await api(port, s.token, '/api/star', { action: 'dismiss' });
        assert.strictEqual(actions.readState(h).star.answer, 'dismissed');
    } finally { s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('the first screen shows until it is read, and the weekly note waits a week', async () => {
    const h = home();
    const notices = require('../packaging/app/notices.cjs');
    const opened = [];
    const s = createServer({ home: h, vsix: false, openUrl: async (u) => { opened.push(u); } });
    const port = Number(new URL(await s.listen()).port);
    const sys = async () => JSON.parse((await request(port, { path: '/api/system', headers: { 'X-Sentry-Token': s.token } })).body);
    try {
        let r = await sys();
        assert.strictEqual(r.welcomed, false);
        assert.strictEqual(r.noteDue, false, 'never before a scan');
        assert.ok(r.team.length >= 3, 'what Team adds is listed');
        await api(port, s.token, '/api/welcome', {});
        const st = actions.readState(h); st.lastScan = { at: new Date().toISOString(), results: [] }; actions.writeState(st, h);
        r = await sys();
        assert.strictEqual(r.welcomed, true);
        assert.strictEqual(r.noteDue, true);
        await api(port, s.token, '/api/note', {});
        assert.strictEqual((await sys()).noteDue, false);
        const now = actions.readState(h); const t = Date.parse(now.note.shownAt);
        assert.strictEqual(notices.noteDue(now, t + 6.9 * 864e5), false);
        assert.strictEqual(notices.noteDue(now, t + 7.1 * 864e5), true);
        assert.strictEqual(notices.noteDue({ ...now, note: { shownAt: 'rubbish' } }, t), true, 'a damaged date does not stop it');
        await api(port, s.token, '/api/open-link', { id: 'team' });
        assert.deepStrictEqual(opened, [notices.TEAM.url]);
    } finally { s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('the Command Center shows locked Team features only in the free version', async () => {
    const { createCommandCenter } = require('../packaging/app/command_center.cjs');
    for (const [edition, locked] of [[undefined, true], ['team', false]]) {
        const h = home();
        let opens = 0;
        const cc = createCommandCenter({ home: h, version: 'test', edition, openTeam: async () => { opens++; } });
        const url = new URL(await cc.listen()); const port = Number(url.port);
        const cookie = 'xs_cc=' + url.searchParams.get('t');
        try {
            const info = JSON.parse((await request(port, { path: '/api/info', headers: { Cookie: cookie } })).body);
            assert.strictEqual(info.label, 'XORAS Sentry Command Center');
            assert.strictEqual(info.edition, locked ? 'free' : 'team');
            assert.strictEqual(info.team.length > 0, locked);
            assert.strictEqual((await request(port, { path: '/api/open-team', method: 'POST', headers: { 'Content-Type': 'application/json' } }, '{}')).code, 403, 'not without the cookie');
            assert.strictEqual(opens, 0);
        } finally { cc.close(); fs.rmSync(h, { recursive: true, force: true }); }
    }
});

test('install refuses anything not offered, and links go only to the known pages', async () => {
    const h = home();
    const opened = [];
    const s = createServer({ home: h, vsix: false, openUrl: async (u) => { opened.push(u); } });
    const port = Number(new URL(await s.listen()).port);
    try {
        const r = await api(port, s.token, '/api/install', { items: [{ id: 'evil' }, { id: 'command-center' }, { id: '__proto__' }] });
        assert.strictEqual(r.code, 400, 'nothing to install');
        assert.ok(!fs.existsSync(components.compDir(h)), 'nothing was downloaded');
        assert.strictEqual((await api(port, s.token, '/api/open-link', { id: 'https://evil.example' })).code, 400);
        assert.deepStrictEqual(opened, []);
    } finally { s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('the Command Center answers only its own browser tab', async () => {
    const h = home();
    const { createCommandCenter } = require('../packaging/app/command_center.cjs');
    const cc = createCommandCenter({ home: h, version: 'test', defaultTarget: path.join(h, 'Developer', 'web') });
    const url = new URL(await cc.listen());
    const port = Number(url.port);
    try {
        assert.strictEqual((await request(port, { path: '/api/info' })).code, 403, 'no cookie');
        assert.strictEqual((await request(port, { path: '/?t=wrong' })).code, 403);
        assert.strictEqual((await request(port, { path: url.pathname + url.search, headers: { Host: 'evil.example:' + port } })).code, 421);
        const swap = await new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: url.pathname + url.search }, (res) => { res.resume(); resolve(res); }));
        assert.strictEqual(swap.statusCode, 303);
        const cookie = String(swap.headers['set-cookie']).split(';')[0];
        assert.match(String(swap.headers['set-cookie']), /HttpOnly/i);
        assert.match(String(swap.headers['set-cookie']), /SameSite=Strict/i);
        const info = await request(port, { path: '/api/info', headers: { Cookie: cookie } });
        assert.strictEqual(info.code, 200);
        assert.strictEqual(JSON.parse(info.body).defaultTarget, path.join(h, 'Developer', 'web'));
        const cross = await request(port, { method: 'POST', path: '/api/cc/scan', headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: 'https://evil.example' } }, '{}');
        assert.strictEqual(cross.code, 403, 'another site cannot start a scan');
    } finally { cc.close(); fs.rmSync(h, { recursive: true, force: true }); }
});

test('the editor extension finds a key, says where, and never shows it', () => {
    const { scanDocument } = require('../packaging/vscode/src/scan.cjs');
    const key = fakeKey();
    const text = `// settings\nmodule.exports = { stripe: "${key}" };\n`;
    const found = scanDocument(text, 'config.js');
    assert.ok(found.length >= 1);
    const f = found[0];
    assert.strictEqual(f.line, 1);
    assert.strictEqual(text.split('\n')[1].slice(f.startCol, f.endCol), key, 'the range covers the key');
    assert.ok(!JSON.stringify(found).includes(key.slice(8)), 'no part of the value is reported');
    assert.deepStrictEqual(scanDocument('x'.repeat(3 * 1024 * 1024), 'big.txt'), [], 'huge files are left to the command line');

    // The extension itself, against a stand-in for the editor.
    const Module = require('module');
    const diags = new Map();
    const disposable = { dispose() {} };
    const uri = { scheme: 'file', fsPath: '/w/config.js', toString: () => 'file:///w/config.js' };
    const vscode = {
        languages: { createDiagnosticCollection: () => ({ set: (u, d) => diags.set(u.toString(), d), delete: (u) => diags.delete(u.toString()), get: (u) => diags.get(u.toString()), dispose() {} }) },
        workspace: {
            getConfiguration: () => ({ get: (_k, dflt) => dflt }), getWorkspaceFolder: () => ({ uri: { fsPath: '/w' } }), asRelativePath: () => 'config.js',
            textDocuments: [{ uri, fileName: '/w/config.js', getText: () => text }],
            onDidOpenTextDocument: () => disposable, onDidChangeTextDocument: () => disposable, onDidSaveTextDocument: () => disposable, onDidCloseTextDocument: () => disposable, onDidChangeConfiguration: () => disposable,
        },
        commands: { registerCommand: () => disposable },
        window: {},
        Range: class { constructor(a, b, c, d) { Object.assign(this, { a, b, c, d }); } },
        Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
        DiagnosticSeverity: { Warning: 1 },
    };
    const load = Module._load;
    Module._load = function (req, ...rest) { return req === 'vscode' ? vscode : load.call(this, req, ...rest); };
    try {
        const ext = require('../packaging/vscode/src/extension.cjs');
        const context = { subscriptions: [] };
        ext.activate(context);
        const d = diags.get('file:///w/config.js');
        assert.ok(d && d.length >= 1, 'the open file is underlined');
        assert.strictEqual(d[0].source, 'Xoras Sentry');
        assert.ok(!d[0].message.includes(key.slice(8)), 'the message holds no value');
    } finally { Module._load = load; }
});

test('a scan ended from outside shows its project name and "Stopped"', async () => {
    const h = home();
    const pidFile = path.join(h, 'pid');
    const s = createServer({ home: h, vsix: false, scanCommand: () => ['/bin/sh', ['-c', `echo $$ > "${pidFile}"; exec sleep 600`]] });
    const port = Number(new URL(await s.listen()).port);
    try {
        const repo = path.join(h, 'Developer', 'web');
        const res = api(port, s.token, '/api/scan', { paths: [repo] });
        assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()));
        process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGTERM');
        const r = (await res).body.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.result).result;
        assert.deepStrictEqual([r.name, r.skipped, r.reason, r.error], ['web', true, 'Stopped.', undefined]);
    } finally { s.stopAll(); s.server.close(); fs.rmSync(h, { recursive: true, force: true }); }
});
