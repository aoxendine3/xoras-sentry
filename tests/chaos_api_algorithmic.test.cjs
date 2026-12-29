'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const { calculateEntropy } = require('../packages/core/src/entropy.cjs');
const { createCommandCenter } = require('../packaging/app/command_center.cjs');
const CLI = path.resolve(__dirname, '../bin/xoras-sentry.cjs');

function approxEqual(actual, expected, tol = 1e-9) {
    assert.ok(Math.abs(actual - expected) <= tol, `Expected ${actual} ≈ ${expected} (tol=${tol})`);
}

// 1. Algorithmic / Mathematical Business Logic (Floating-Point Tolerance)
test('Algorithmic: Shannon entropy satisfies exact information-theoretic bounds within 1e-9', () => {
    approxEqual(calculateEntropy(''), 0.0);
    approxEqual(calculateEntropy('aaaaaaaaaaaa'), 0.0);
    approxEqual(calculateEntropy('abababababab'), 1.0);
    approxEqual(calculateEntropy('0123456789abcdef'), 4.0);
    approxEqual(calculateEntropy('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'), 6.0);
    // Monotonicity: larger uniform alphabet strictly increases entropy
    assert.ok(calculateEntropy('abcd') < calculateEntropy('abcdefgh'));
});

// 2. Chaos & Failure Testing (Hostile Filesystem Topologies)
test('Chaos/Failure: Scanner survives symlink loops, unreadable files, binary NULs, empty dirs & ReDoS', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-chaos-'));
    const unreadable = path.join(tmp, 'locked.js');
    try {
        // Empty dir
        fs.mkdirSync(path.join(tmp, 'empty_sub'));
        // Symlink loop
        fs.symlinkSync(tmp, path.join(tmp, 'loop_self'));
        // Broken symlink
        fs.symlinkSync('/nonexistent/target/file.js', path.join(tmp, 'dangling.js'));
        // Binary NUL blob
        fs.writeFileSync(path.join(tmp, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255, 65, 66, 0]));
        // Unreadable file
        fs.writeFileSync(unreadable, 'const ok = 1;\n');
        fs.chmodSync(unreadable, 0o000);
        // 120KB single-line ReDoS input
        fs.writeFileSync(path.join(tmp, 'redos.txt'), 'X'.repeat(120_000) + '\n');

        const t0 = Date.now();
        const out = execFileSync(process.execPath, [CLI, tmp, '--secrets-only'], { encoding: 'utf8' });
        const elapsed = Date.now() - t0;
        assert.ok(out.includes('PASSED'), 'Clean chaos directory must pass without crashing');
        assert.ok(elapsed < 5000, `Chaos scan took too long: ${elapsed} ms`);

        // Failure mode: nonexistent target must fail-closed (exit 1)
        let failRc = 0;
        try {
            execFileSync(process.execPath, [CLI, path.join(tmp, 'does_not_exist'), '--secrets-only'], { stdio: 'pipe' });
        } catch (err) {
            failRc = err.status || 1;
        }
        assert.equal(failRc, 1, 'Nonexistent target must fail-closed with exit code 1');
    } finally {
        try { fs.chmodSync(unreadable, 0o644); } catch (_e) {}
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

// 3. API Contract, Security & Concurrency Chaos Testing
test('API + Chaos: Command Center enforces 421 Host, 403 Cookie, 415 Content-Type, 400 Traversal, 200 Valid & 8-way concurrent burst', async () => {
    const cc = createCommandCenter({ version: '2.0.2' });
    const url = await cc.listen();
    const base = url.split('?')[0];
    const tok = cc.token;

    const req = (p, { method = 'GET', body = null, cookie = `xs_cc=${tok}`, host = null, contentType = 'application/json' } = {}) =>
        new Promise((resolve, reject) => {
            const u = new URL(p, base);
            const headers = { Host: host || u.host };
            if (cookie) headers.Cookie = cookie;
            if (method === 'POST') {
                headers['Content-Type'] = contentType;
                headers.Origin = u.origin;
            }
            const r = http.request(u, { method, headers }, (resp) => {
                let d = '';
                resp.on('data', (c) => { d += c; });
                resp.on('end', () => resolve({ status: resp.statusCode, body: d }));
            });
            r.on('error', reject);
            if (body !== null) r.write(typeof body === 'string' ? body : JSON.stringify(body));
            r.end();
        });

    try {
        // Security gates
        assert.equal((await req('/api/info', { host: 'evil.attacker.local:9999' })).status, 421, 'DNS rebinding Host must return 421');
        assert.equal((await req('/api/info', { cookie: '' })).status, 403, 'Missing cookie must return 403');
        assert.equal((await req('/api/scan', { method: 'POST', body: '{}', contentType: 'text/plain' })).status, 415, 'Non-JSON POST must return 415');
        assert.equal((await req('/api/scan', { method: 'POST', body: { target: '/etc' } })).status, 400, 'Outside-home path must return 400');
        assert.equal((await req('/api/scan', { method: 'POST', body: '{malformed-json' })).status, 400, 'Malformed JSON must return 400 cleanly');
        assert.equal((await req('/api/does-not-exist')).status, 404, 'Unknown API must return 404');

        // Happy paths
        assert.equal((await req('/lab')).status, 200, 'Lab Bench HTML must return 200');
        const parity = JSON.parse((await req('/api/parity')).body);
        assert.equal(parity.available, true);
        assert.ok(parity.rows.length > 0);

        // 8-way concurrent burst chaos test
        const burst = await Promise.all(Array.from({ length: 8 }, () => req('/api/info')));
        assert.ok(burst.every((r) => r.status === 200), 'All 8 concurrent API requests must succeed with HTTP 200');
    } finally {
        cc.close();
    }
});
