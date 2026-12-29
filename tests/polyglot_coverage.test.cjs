'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const CLI = path.resolve(__dirname, '../bin/xoras-sentry.cjs');

function runScan(args, cwd) {
    let stdout = '';
    let exitCode = 0;
    try {
        stdout = execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
    } catch (err) {
        exitCode = err.status || 1;
        stdout = (err.stdout || '').toString();
    }
    const report = JSON.parse(stdout);
    const allFindings = Array.isArray(report.findings)
        ? report.findings
        : Object.values(report.findings || {}).flat();
    return { exitCode, foundFiles: new Set(allFindings.map((f) => path.basename(f.file))) };
}

test('polyglot full scan catches secrets across .py, .yml, .tf, .tfvars, .hcl, .json, and Dockerfile', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-polyglot-'));
    try {
        const fixtures = {
            'app.py': 'AWS_KEY = "AKIAIOSFODNN7EXAMPLE11"\n',
            'deploy.yml': 'env:\n  AWS_ACCESS_KEY_ID: AKIAIOSFODNN7EXAMPLE22\n',
            'main.tf': 'variable "aws_key" {\n  default = "AKIAIOSFODNN7EXAMPLE33"\n}\n',
            'prod.tfvars': 'aws_key = "AKIAIOSFODNN7EXAMPLE44"\n',
            'stack.hcl': 'secret = "AKIAIOSFODNN7EXAMPLE55"\n',
            'secrets.json': '{"aws_access_key_id": "AKIAIOSFODNN7EXAMPLE66"}\n',
            'Dockerfile': 'ENV AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE77\n',
        };
        for (const [name, content] of Object.entries(fixtures)) {
            fs.writeFileSync(path.join(tmp, name), content, 'utf8');
        }
        const { exitCode, foundFiles } = runScan([tmp, '--secrets-only', '--json'], tmp);
        assert.equal(exitCode, 1, 'Expected fail-closed exit code 1');
        for (const expected of Object.keys(fixtures)) {
            assert.ok(foundFiles.has(expected), `Expected finding in ${expected}, got ${[...foundFiles].join(', ')}`);
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('polyglot --delta mode catches staged .py, .yml, .tf, and .json secrets', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-polyglot-delta-'));
    try {
        execFileSync('git', ['init', '-q'], { cwd: tmp });
        execFileSync('git', ['config', 'user.email', 'test@xoras.local'], { cwd: tmp });
        execFileSync('git', ['config', 'user.name', 'Xoras Test'], { cwd: tmp });
        fs.writeFileSync(path.join(tmp, 'README.md'), '# base\n', 'utf8');
        execFileSync('git', ['add', 'README.md'], { cwd: tmp });
        execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmp });

        const staged = {
            'worker.py': 'KEY = "AKIAIOSFODNN7EXAMPLE81"\n',
            'ci.yml': 'token: AKIAIOSFODNN7EXAMPLE82\n',
            'infra.tf': 'default = "AKIAIOSFODNN7EXAMPLE83"\n',
            'cfg.json': '{"key": "AKIAIOSFODNN7EXAMPLE84"}\n',
        };
        for (const [name, content] of Object.entries(staged)) {
            fs.writeFileSync(path.join(tmp, name), content, 'utf8');
        }
        execFileSync('git', ['add', ...Object.keys(staged)], { cwd: tmp });

        const { exitCode, foundFiles } = runScan(['.', '--delta', '--secrets-only', '--json'], tmp);
        assert.equal(exitCode, 1, 'Expected --delta fail-closed exit code 1');
        for (const expected of Object.keys(staged)) {
            assert.ok(foundFiles.has(expected), `Expected --delta finding in ${expected}, got ${[...foundFiles].join(', ')}`);
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
