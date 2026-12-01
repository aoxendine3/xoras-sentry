#!/usr/bin/env node
/**
 * XORAS Sentry // env-integrity-sentry (L4 Transport Protocol Gate)
 * Standalone entry point for infrastructure integrity verification.
 *
 * Usage:
   node bin/env-integrity-sentry.cjs --verify
 *
 * Exit codes:
   0 = integrity verified (protocol OK)
   1 = integrity failure (protocol failure)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const RULES_PATH = path.join(ROOT, 'rules', 'default.json');
const SIGNER_PATH = path.join(ROOT, 'action', 'src', 'lib', 'signer.cjs');
const SCANNER_PATH = path.join(ROOT, 'packages', 'core', 'src', 'scanner.cjs');

let failures = [];

function logFail(msg) {
  failures.push(msg);
  console.error(`❌ ${msg}`);
}

function logOk(msg) {
  console.log(`✅ ${msg}`);
}

// 1. Rules file integrity
try {
  const rulesRaw = fs.readFileSync(RULES_PATH, 'utf8');
  const rules = JSON.parse(rulesRaw);
  const rulesHash = crypto.createHash('sha256').update(rulesRaw).digest('hex');
  logOk(`rules/default.json present and valid (sha256: ${rulesHash.slice(0,12)}...)`);
  if (!Array.isArray(rules.profiles) || rules.profiles.length === 0) {
    logFail('rules/default.json: profiles array missing or empty');
  }
} catch (e) {
  logFail(`rules/default.json unreadable: ${e.message}`);
}

// 2. Signer module loads and produces verifiable tokens
try {
  const PrincipalSigner = require(SIGNER_PATH);
  const signer = new PrincipalSigner('integrity-gate-test-secret');
  const token = signer.sign({ env: 'verify', t: Date.now() });
  if (!signer.verify(token)) {
    logFail('PrincipalSigner: sign/verify round-trip failed');
  } else {
    logOk('PrincipalSigner: HMAC-SHA256 sign/verify round-trip OK');
  }
} catch (e) {
  logFail(`action/src/lib/signer.cjs failed to load: ${e.message}`);
}

// 3. Core scanner module loads
try {
  require(SCANNER_PATH);
  logOk('packages/core/src/scanner.cjs loads cleanly');
} catch (e) {
  logFail(`packages/core/src/scanner.cjs failed to load: ${e.message}`);
}

// 4. Boundary gate module loads
try {
  require(path.join(ROOT, 'action', 'boundary_gate.cjs'));
  logOk('action/boundary_gate.cjs loads cleanly');
} catch (e) {
  logFail(`action/boundary_gate.cjs failed to load: ${e.message}`);
}

// Report
console.log(`\n[XORAS env-integrity-sentry] ${failures.length === 0 ? 'INTEGRITY VERIFIED' : 'INTEGRITY FAILED'}`);
if (failures.length > 0) {
  console.log(`Failures: ${failures.join('; ')}`);
  process.exit(1);
} else {
  process.exit(0);
}
