#!/usr/bin/env node
'use strict';
// Sentry Lab — TEST BUILD. Local only (binds 127.0.0.1). Publishes nothing.
// Usage:
//   node lab/sentry-lab.cjs                 start the UI at http://127.0.0.1:4317
//   node lab/sentry-lab.cjs --fixtures      print fixture precision/recall
//   node lab/sentry-lab.cjs --scan <dir>    run one scan and print the value-free report
//   node lab/sentry-lab.cjs --history <repo> compare Sentry --history with gitleaks
//   node lab/sentry-lab.cjs --dart          run the DART cage lattice stage
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const engine = require('./engine.cjs');
const cc = require('./command.cjs');

const UI = path.join(__dirname, 'ui');
const PORT = Number(process.env.SENTRY_LAB_PORT || 4317);
const args = process.argv.slice(2);
const argAfter = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

function allowedTarget(p) {
  const abs = path.resolve(p);
  return abs.startsWith(os.homedir() + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isDirectory();
}

async function cli() {
  if (args.includes('--fixtures')) { console.log(JSON.stringify(await engine.fixtureEval(), null, 2)); return true; }
  if (argAfter('--scan')) { console.log(JSON.stringify(await engine.runScan(argAfter('--scan')), null, 2)); return true; }
  if (argAfter('--history')) { console.log(JSON.stringify(await engine.historyCompare(path.resolve(argAfter('--history'))), null, 2)); return true; }
  if (args.includes('--dart')) { const r = await engine.runDart(); console.log(JSON.stringify(r, null, 2)); process.exitCode = r.ok ? 0 : 1; return true; }
  return false;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) { return new Promise(r => { let b = ''; req.on('data', d => { if (b.length < 1e5) b += d; }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); }); }

// Each report runs in its own process (lab/cc-worker.cjs): the scanner calls git synchronously,
// and on a slow disk that would otherwise freeze every other request.
function runWorker(kind, target) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(__dirname, 'cc-worker.cjs'), kind, target], { maxBuffer: 512 * 1024 * 1024, timeout: 15 * 60 * 1000 }, (err, stdout) => {
      let body = null; try { body = JSON.parse(stdout); } catch { /* fall through */ }
      if (body && !body.error && !err) return resolve(body);
      reject(new Error((body && body.error) || (err && err.killed ? 'report took longer than 15 minutes and was stopped' : String(err ? err.message : 'no output')).split('\n')[0]));
    });
  });
}
let dartRun = null;
const inflight = new Map(); // same report for the same target is run once at a time
function serve({ open = false } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      // Host must be this loopback server (blocks DNS-rebinding pages from reading the API).
      if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(String(req.headers.host || ''))) return send(res, 421, { error: 'host not allowed' });
      // Same-origin only for API calls (blocks other local pages from driving the lab).
      if (req.method === 'POST' && req.headers.origin && req.headers.origin !== `http://127.0.0.1:${PORT}`) return send(res, 403, { error: 'origin not allowed' });
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
      if (req.method === 'GET' && url.pathname === '/api/info') {
        return send(res, 200, { label: engine.BUILD_LABEL, versions: engine.versions(), rules: engine.rules(), dart: engine.dartInfo(), defaultTarget: path.resolve(__dirname, '..') });
      }
      if (req.method === 'POST' && url.pathname === '/api/scan') {
        const { target } = await readBody(req);
        if (!target || !allowedTarget(target)) return send(res, 400, { error: 'target must be an existing directory inside your home folder' });
        return send(res, 200, await engine.runScan(target));
      }
      // ---- Command Center (read-only reports; targets must be folders inside home) ----
      if (req.method === 'GET' && url.pathname === '/api/dirs') {
        try { return send(res, 200, cc.listDirs(url.searchParams.get('path') || os.homedir())); } catch (e) { return send(res, 400, { error: e.message }); }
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
      if (req.method === 'POST' && url.pathname === '/api/demo-repo') return send(res, 200, cc.demoRepo());
      if (req.method === 'POST' && url.pathname === '/api/dart') {
        if (!dartRun) dartRun = engine.runDart().finally(() => { setTimeout(() => { dartRun = null; }, 0); });
        return send(res, 200, await dartRun);
      }
      if (req.method === 'GET') {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname === '/lab' ? 'lab.html' : url.pathname.replace(/^\/+/, '');
        const file = path.resolve(UI, rel);
        if (!file.startsWith(UI + path.sep) || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
        // Run from source, the pages say so. The same pages inside the app do not.
        if (path.extname(file) === '.html') return send(res, 200, fs.readFileSync(file, 'utf8').replace('Runs on this computer only', 'TEST BUILD · not a release · runs on this computer only'), TYPES['.html']);
        return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
      }
      send(res, 404, { error: 'not found' });
    } catch (e) { send(res, 500, { error: String(e.message || e) }); }
  });
  server.listen(PORT, '127.0.0.1', () => {
    const u = `http://127.0.0.1:${PORT}/`;
    console.log(`${engine.BUILD_LABEL} (v${engine.LAB_VERSION}) — local only at ${u}`);
    if (open && process.platform === 'darwin') execFile('open', [u], () => {});
  });
  return server;
}

if (require.main === module) cli().then(done => { if (!done) serve({ open: !args.includes('--no-open') }); }).catch(e => { console.error(e); process.exit(1); });
module.exports = { serve, allowedTarget };
