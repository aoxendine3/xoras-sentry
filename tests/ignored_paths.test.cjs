'use strict';
// Git-ignored files and virtualenv/site-packages dirs are skipped by default;
// --include-ignored (options.includeIgnored) scans them again.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { scanSource } = require('../packages/core/src/scanner.cjs');

// Built by concatenation so this test file itself never matches a secret pattern.
const FAKE_KEY = 'const k = "' + 'AKIA' + 'IOSFODNN7EXAMPLE";\n';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-ignored-')); }
function write(root, rel, body) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
}
const flagged = (res, rel) => res.hardcodedSecrets.some(s => s.file.split(path.sep).join('/').endsWith(rel));

test('git-ignored files are skipped by default and scanned with includeIgnored', async (t) => {
    if (spawnSync('git', ['--version']).status !== 0) return t.skip('git not installed');
    const root = tmp();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    spawnSync('git', ['init', '-q'], { cwd: root });
    write(root, '.gitignore', 'build-out/\nlocal.secret.js\n');
    write(root, 'src/app.js', FAKE_KEY);              // tracked-eligible: must be flagged
    write(root, 'build-out/bundle.js', FAKE_KEY);     // ignored dir
    write(root, 'local.secret.js', FAKE_KEY);         // ignored file

    const def = await scanSource(root);
    assert.ok(flagged(def, 'src/app.js'), 'control: non-ignored file must be flagged');
    assert.ok(!flagged(def, 'build-out/bundle.js'), 'ignored dir must be skipped');
    assert.ok(!flagged(def, 'local.secret.js'), 'ignored file must be skipped');

    const all = await scanSource(root, new Map(), [], 0, null, null, { includeIgnored: true });
    assert.ok(flagged(all, 'build-out/bundle.js'), 'includeIgnored scans ignored dir');
    assert.ok(flagged(all, 'local.secret.js'), 'includeIgnored scans ignored file');
});

test('virtualenv and site-packages dirs are skipped even outside git', async (t) => {
    const root = tmp();
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    write(root, 'main.js', FAKE_KEY);
    write(root, '.venv-build/lib/python3.14/site-packages/pkg/mod.js', FAKE_KEY);
    write(root, 'venv/lib/x.js', FAKE_KEY);
    write(root, 'vendor/site-packages/y.js', FAKE_KEY);

    const def = await scanSource(root);
    assert.ok(flagged(def, 'main.js'), 'control: normal file must be flagged');
    assert.ok(!def.hardcodedSecrets.some(s => /venv|site-packages/.test(s.file)), 'venv/site-packages skipped');

    const all = await scanSource(root, new Map(), [], 0, null, null, { includeIgnored: true });
    assert.ok(flagged(all, 'pkg/mod.js'), 'includeIgnored scans virtualenvs');
});
