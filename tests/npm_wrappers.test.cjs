'use strict';
// The two small npm packages must run today's scanner when installed on their own, as a user gets them.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
for (const [dir, bin] of [['cli', 'cli.cjs'], ['secret-sentry', 'secret-sentry.cjs']]) {
    test(`packages/${dir} works on its own, finds a key and leaves the folder alone`, () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', dir, 'package.json'), 'utf8'));
        assert.deepStrictEqual(Object.keys(pkg.dependencies), ['xoras-sentry']);
        const box = fs.mkdtempSync(path.join(os.tmpdir(), 'wrap-'));
        try {
            const at = path.join(box, 'node_modules', pkg.name);
            fs.mkdirSync(at, { recursive: true });
            for (const f of ['bin', 'package.json']) fs.cpSync(path.join(ROOT, 'packages', dir, f), path.join(at, f), { recursive: true });
            fs.symlinkSync(ROOT, path.join(box, 'node_modules', 'xoras-sentry'), 'junction');
            const proj = path.join(box, 'proj'); fs.mkdirSync(proj);
            const run = () => spawnSync(process.execPath, [path.join(at, 'bin', bin), '.', '--secrets-only'], { cwd: proj, encoding: 'utf8' });
            const kept = ['audit-notes.md', 'sales-report.csv', 'snapshot-1.json'];
            for (const f of kept) fs.writeFileSync(path.join(proj, f), '{}');
            assert.strictEqual(run().status, 0, 'a clean folder passes');
            fs.writeFileSync(path.join(proj, 'a.js'), `const t = "ghp_${'a1B2c3D4e5F6'.repeat(3)}";\n`);
            const r = run();
            assert.strictEqual(r.status, 1, r.stdout + r.stderr);
            for (const f of kept) assert.ok(fs.existsSync(path.join(proj, f)), `${f} was deleted`);
        } finally { fs.rmSync(box, { recursive: true, force: true }); }
    });
}
