const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PrincipalSigner = require('../action/src/lib/signer.cjs');
const { escapeHtml, generateHtmlReport } = require('../packages/cli/lib/reporter.cjs');
const { getSecretPatterns } = require('../packages/core/src/policy.cjs');

test('PrincipalSigner fails closed when secret is missing and verifies HS256 timing-safely', () => {
  const prev = process.env.XORAS_PRINCIPAL_SECRET;
  delete process.env.XORAS_PRINCIPAL_SECRET;
  assert.throws(() => new PrincipalSigner(), /FAIL-CLOSED/);

  const signer = new PrincipalSigner('test-secret-key-at-least-16-chars');
  const tok = signer.sign({ status: 'PASSED' });
  assert.equal(signer.verify(tok), true);

  const parts = tok.split('.');
  const noneHdr = Buffer.from(JSON.stringify({ alg: 'none', typ: 'XORAS-AUDIT' })).toString('base64url');
  assert.equal(signer.verify(`${noneHdr}.${parts[1]}.${parts[2]}`), false);
  assert.equal(signer.verify(`${parts[0]}.${parts[1]}.tampered`), false);

  if (prev !== undefined) process.env.XORAS_PRINCIPAL_SECRET = prev;
});

test('boundary_gate fails closed without signing key and validates certificates', () => {
  const gate = require('../action/boundary_gate.cjs');
  const prev = process.env.XORAS_BOUNDARY_SIGNING_KEY;
  delete process.env.XORAS_BOUNDARY_SIGNING_KEY;
  assert.throws(() => gate.mintCertificate('const x = 1;', 'TEST', 'a.js'), /FAIL-CLOSED/);

  process.env.XORAS_BOUNDARY_SIGNING_KEY = ['boundary', 'test', 'signing', 'key', '16chars'].join('-');
  const cert = gate.mintCertificate('const x = 1;', 'TEST', 'a.js');
  assert.equal(gate.verifyCertificate(cert, 'const x = 1;').valid, true);
  assert.equal(gate.verifyCertificate(cert, 'const x = 2;').valid, false);

  if (prev !== undefined) process.env.XORAS_BOUNDARY_SIGNING_KEY = prev;
  else delete process.env.XORAS_BOUNDARY_SIGNING_KEY;
});

test('HTML reporter escapes XSS payloads and handles missing trace', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-rep-'));
  const oldCwd = process.cwd();
  process.chdir(tmp);
  try {
    const out = generateHtmlReport(
      tmp,
      {
        hardcodedSecrets: [{ type: '<img src=x>', file: 'a.js', line: 1 }],
        hallucinations: [{ file: 'b.js', line: 2, var: '<svg onload=alert(1)>' }],
      },
      { result: 'FAILED', high: 1, medium: 0, low: 1 }
    );
    const html = fs.readFileSync(out, 'utf8');
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes('<img src=x>'));
    assert.ok(html.includes('&lt;img src=x&gt;'));
  } finally {
    process.chdir(oldCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a scan never deletes files, whatever they are called', () => {
    const { spawnSync } = require('child_process');
    // The two small packages load xoras-sentry as a dependency. Point it at this repo, so the test also runs without npm install.
    const mods = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-mods-'));
    fs.symlinkSync(path.join(__dirname, '..'), path.join(mods, 'xoras-sentry'), 'junction');
    const names = ['my-tax-audit.pdf', 'quarterly-report.docx', 'audit-report.json', 'snapshot-1.json', 'report.txt', 'keep.txt'];
    for (const bin of ['bin/xoras-sentry.cjs', 'packages/cli/bin/cli.cjs', 'packages/secret-sentry/bin/secret-sentry.cjs']) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-no-delete-'));
        try {
            for (const n of names) fs.writeFileSync(path.join(dir, n), 'mine');
            const r = spawnSync(process.execPath, [path.join(__dirname, '..', bin), '.'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_PATH: mods } });
            assert.match(r.stdout, /Result:/, `${bin} did not finish a scan`);
            for (const n of names) assert.strictEqual(fs.readFileSync(path.join(dir, n), 'utf8'), 'mine', `${bin} changed ${n}`);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
    fs.rmSync(mods, { recursive: true, force: true });
});

test('policy detects live Stripe keys (sk_live_, rk_live_, whsec_)', () => {
  const stripe = getSecretPatterns().find(p => p.name === 'Stripe');
  assert.ok(stripe);
  assert.equal(stripe.regex.test('sk_live_' + 'A'.repeat(24)), true);
  assert.equal(stripe.regex.test('rk_live_' + 'B'.repeat(24)), true);
  assert.equal(stripe.regex.test('whsec_' + 'C'.repeat(24)), true);
});
