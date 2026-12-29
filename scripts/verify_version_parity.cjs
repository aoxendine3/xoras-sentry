#!/usr/bin/env node
'use strict';
/**
 * Mechanically enforces version, release-tag, landing-page, and post-deployment audit
 * link parity across package.json, README.md, CHANGELOG.md, docs/index.html, index.html,
 * and docs/UNIVERSAL_POST_DEPLOYMENT_AUDIT.md. Fails closed (exit 1) on any drift.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ver = pkg.version;

const checks = [
  ['package.json homepage points to GitHub Pages', () => pkg.homepage === 'https://aoxendine3.github.io/xoras-sentry/'],
  ['README.md matches package.json version', () => fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').includes(`(\`v${ver}\`)`)],
  ['README.md links to GitHub Pages #install', () => fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').includes('https://aoxendine3.github.io/xoras-sentry/#install')],
  ['README.md links to Release tag, all tags, and Universal Audit', () => {
    const r = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    return r.includes(`releases/tag/v${ver}`) && r.includes('/tags)') && r.includes('audit.html') && r.includes('UNIVERSAL_POST_DEPLOYMENT_AUDIT.md');
  }],
  ['README.md has zero stale v2.0.0 DMG links or LLC', () => {
    const r = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    return !/2\.0\.0-macos|2\.0\.0-windows|2\.0\.0-linux/.test(r) && !/\bLLC\b/.test(r);
  }],
  ['CHANGELOG.md documents current version', () => fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8').includes(`## [${ver}]`)],
  ['docs/index.html matches version and links to audit.html & tags', () => {
    const h = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
    return h.includes(`v${ver}`) && h.includes('audit.html') && h.includes('/tags"') && !/releases\/download\/v2\.0\.0/.test(h) && !/\bLLC\b/.test(h);
  }],
  ['root index.html matches version and links to audit.html & tags', () => {
    const h = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    return h.includes(`v${ver}`) && h.includes('audit.html') && h.includes('/tags"') && !/\bLLC\b/.test(h);
  }],
  ['docs/audit.html & root audit.html & docs/UNIVERSAL_POST_DEPLOYMENT_AUDIT.md exist', () =>
    fs.existsSync(path.join(ROOT, 'docs', 'audit.html')) &&
    fs.existsSync(path.join(ROOT, 'audit.html')) &&
    fs.existsSync(path.join(ROOT, 'docs', 'UNIVERSAL_POST_DEPLOYMENT_AUDIT.md'))],
  ['Zero stale v2.0.1 Action SHA (8cd75ad) across README & landing pages', () => {
    const files = ['README.md', path.join('docs', 'index.html'), 'index.html'];
    return files.every((f) => !fs.readFileSync(path.join(ROOT, f), 'utf8').includes('8cd75ad'));
  }],
];

let failed = 0;
for (const [name, fn] of checks) {
  let ok = false;
  try { ok = Boolean(fn()); } catch (_e) { ok = false; }
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
  if (!ok) failed++;
}
if (failed > 0) {
  console.error(`VERSION_PARITY_FAILED (${failed} check(s))`);
  process.exit(1);
}
console.log(`VERSION_PARITY_VERIFIED: ${checks.length}/${checks.length} PASSED (v${ver})`);
