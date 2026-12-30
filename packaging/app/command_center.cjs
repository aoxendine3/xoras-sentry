'use strict';
/**
 * Xoras Sentry app: the Command Center (lab/ui) served by the app itself, on its own
 * loopback port, so its pages and their /api calls work unchanged.
 *
 * Same rules as the setup screens: 127.0.0.1 only, random port, Host must match (421),
 * and a per-run token. The browser shows the token once (/?t=…); we swap it for an
 * HttpOnly, SameSite=Strict cookie and send the browser to / so the token leaves the
 * address bar. Every other request needs that cookie. POSTs must be JSON from this origin.
 * Reports run in their own process (the scanner calls git synchronously).
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { killProcessTree } = require('./platform.cjs');
const { TEAM } = require('./notices.cjs');

const UI_FILES = ['index.html', 'cc.css', 'cc.js', 'constellation.js', 'lab.html', 'lab.css', 'app.js', 'graph3d.js', 'vendor/three.module.min.js', 'vendor/three.LICENSE'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.LICENSE': 'text/plain; charset=utf-8' };
const LAB_UI = path.resolve(__dirname, '../../lab/ui');

function isSea() { try { return require('node:sea').isSea(); } catch (_e) { return false; } }

/** A Command Center page: from the app's sealed assets when packaged, from lab/ui in development. */
function uiFile(rel) {
    if (!UI_FILES.includes(rel)) return null;
    if (isSea()) {
        try { return Buffer.from(require('node:sea').getAsset(`cc/${rel}`)); } catch (_e) { return null; }
    }
    try { return fs.readFileSync(path.join(LAB_UI, rel)); } catch (_e) { return null; }
}

/** How a report runs: this binary with --cc-worker when packaged, lab/cc-worker.cjs in development. */
function workerCommand(kind, target) {
    if (isSea()) return [process.execPath, ['--cc-worker', kind, target]];
    return [process.execPath, [path.resolve(__dirname, '../../lab/cc-worker.cjs'), kind, target]];
}

function cookieToken(req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)xs_cc=([0-9a-f]{48})/);
    return m ? m[1] : '';
}

function safeEqual(a, b) {
    const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function createCommandCenter(opts = {}) {
    const cc = require('../../lab/command.cjs');
    const engine = require('../../lab/engine.cjs');
    const token = crypto.randomBytes(24).toString('hex');
    const home = opts.home || os.homedir();
    const inflight = new Map();
    const children = new Set();
    let port = 0;

    function runWorker(kind, target) {
        return new Promise((resolve, reject) => {
            const [cmd, args] = workerCommand(kind, target);
            // Own process group, so stopping it also stops the git it started.
            const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: opts.env || process.env });
            children.add(child);
            const out = []; let size = 0;
            child.stdout.on('data', (d) => { size += d.length; if (size < 512 * 1024 * 1024) out.push(d); });
            child.stderr.on('data', () => {});
            const timer = setTimeout(() => kill(child), 15 * 60 * 1000);
            child.on('close', (code, signal) => {
                clearTimeout(timer); children.delete(child);
                let body = null;
                try { body = JSON.parse(Buffer.concat(out).toString('utf8')); } catch (_e) { /* fall through */ }
                if (body && !body.error && code === 0) return resolve(body);
                reject(new Error((body && body.error) || (signal ? 'The report was stopped.' : 'The report stopped without a result.')));
            });
        });
    }

    function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
        res.writeHead(code, {
            'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            ...extra,
        });
        res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    }

    function readBody(req) {
        return new Promise((resolve) => {
            let b = '';
            req.on('data', (d) => { if (b.length < 1e5) b += d; });
            req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (_e) { resolve({}); } });
        });
    }

    const server = http.createServer(async (req, res) => {
        try {
            if (String(req.headers.host || '') !== `127.0.0.1:${port}`) return send(res, 421, { error: 'host not allowed' });
            const url = new URL(req.url, `http://127.0.0.1:${port}`);
            // First visit: swap the one-time token in the address for a cookie.
            if (req.method === 'GET' && url.pathname === '/' && url.searchParams.has('t')) {
                if (!safeEqual(url.searchParams.get('t'), token)) return send(res, 403, 'Open the Command Center from the Xoras Sentry app.', 'text/plain; charset=utf-8');
                return send(res, 303, '', 'text/plain; charset=utf-8', { Location: '/', 'Set-Cookie': `xs_cc=${token}; Path=/; HttpOnly; SameSite=Strict` });
            }
            if (!safeEqual(cookieToken(req), token)) return send(res, 403, 'Open the Command Center from the Xoras Sentry app.', 'text/plain; charset=utf-8');
            if (req.method === 'POST') {
                if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${port}`) return send(res, 403, { error: 'origin not allowed' });
                if ((req.headers['content-type'] || '').split(';')[0] !== 'application/json') return send(res, 415, { error: 'JSON only' });
            }
            if (req.method === 'GET' && url.pathname === '/api/info') {
                return send(res, 200, {
                    label: 'XORAS Sentry Command Center',
                    edition: opts.edition === 'team' ? 'team' : 'free',
                    team: opts.edition === 'team' ? [] : TEAM.items,
                    versions: { 'xoras-sentry': opts.version || 'dev', lab: 'app' },
                    defaultTarget: opts.defaultTarget || home,
                    rules: engine.rules(),
                    dart: engine.dartInfo(),
                });
            }
            if (req.method === 'POST' && url.pathname === '/api/scan') {
                const { target } = await readBody(req);
                if (!target || !cc.allowedDir(target)) return send(res, 400, { error: 'target must be an existing directory inside your home folder' });
                return send(res, 200, await engine.runScan(path.resolve(target)));
            }
            if (req.method === 'POST' && url.pathname === '/api/dart') {
                const info = engine.dartInfo();
                if (!info.present) return send(res, 200, { ok: false, skipped: true, summary: 'DART cage lattice suite is only present in the full SSOT developer repo.' });
                return send(res, 200, await engine.runDart());
            }
            if (req.method === 'GET' && url.pathname === '/api/dirs') {
                try { return send(res, 200, cc.listDirs(url.searchParams.get('path') || home)); } catch (e) { return send(res, 400, { error: e.message }); }
            }
            if (req.method === 'GET' && url.pathname === '/api/parity') return send(res, 200, cc.parityReport());
            if (req.method === 'GET' && url.pathname === '/api/rules') return send(res, 200, cc.rulesReport());
            if (req.method === 'POST' && ['/api/cc/scan', '/api/cc/history', '/api/cc/ci'].includes(url.pathname)) {
                const { target } = await readBody(req);
                if (!target || !cc.allowedDir(target)) return send(res, 400, { error: 'target must be an existing directory inside your home folder' });
                const kind = url.pathname.split('/').pop();
                const key = kind + '|' + path.resolve(target);
                if (!inflight.has(key)) inflight.set(key, runWorker(kind, path.resolve(target)).finally(() => inflight.delete(key)));
                try { return send(res, 200, await inflight.get(key)); } catch (e) { return send(res, 422, { error: String(e.message || e) }); }
            }
            if (req.method === 'POST' && url.pathname === '/api/open-team') {
                if (!opts.openTeam) return send(res, 404, { error: 'not found' });
                await opts.openTeam();
                return send(res, 200, { ok: true });
            }
            if (req.method === 'POST' && url.pathname === '/api/demo-repo') return send(res, 200, cc.demoRepo());
            if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
                const rel = url.pathname === '/' ? 'index.html' : (url.pathname === '/lab' || url.pathname === '/lab/' ? 'lab.html' : url.pathname.replace(/^\/+/, ''));
                const body = uiFile(rel);
                if (!body) return send(res, 404, { error: 'not found' });
                const ext = rel.endsWith('.LICENSE') ? '.LICENSE' : path.extname(rel);
                return send(res, 200, body, TYPES[ext] || 'application/octet-stream');
            }
            send(res, 404, { error: 'not found' });
        } catch (e) { if (!res.headersSent) send(res, 500, { error: String(e.message || e) }); else res.end(); }
    });

    function kill(child) {
        killProcessTree(child);
    }

    return {
        server,
        token,
        listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(`http://127.0.0.1:${port}/?t=${token}`); })),
        stopAll: () => { for (const c of children) kill(c); },
        close: () => { for (const c of children) kill(c); server.close(); },
    };
}

module.exports = { createCommandCenter, UI_FILES, uiFile };
