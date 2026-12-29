#!/usr/bin/env node
'use strict';
// Sentry Lab (test build): Sentry --history vs gitleaks on the generated private repo (default) or a repo you name.
// Output is value-free: scenario ids, rule names, counts and timings. Usage: node lab/history_compare.cjs [repo]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildRepo, scenarioOf, SCENARIOS } = require('./history_repo.cjs');
const { historyCompare } = require('./engine.cjs');

async function main() {
  const given = process.argv[2];
  const dir = given ? path.resolve(given) : buildRepo();
  try {
    const r = await historyCompare(dir);
    const commits = Number(execFileSync('git', ['rev-list', '--all', '--count'], { cwd: dir }).toString().trim());
    const gl = r.gitleaks.findings || [];
    const out = { repo: given ? path.basename(dir) : 'generated private test repo', commits, branches: execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: dir }).toString().trim().split('\n').length,
      gitleaksVersion: execFileSync('gitleaks', ['version']).toString().trim(),
      sentry: { ms: r.sentry.ms, findings: r.sentry.findings.length, rules: count(r.sentry.findings.map(f => f.rule)) },
      gitleaks: { ms: r.gitleaks.ms, findings: gl.length, rules: count(gl.map(f => f.rule)), error: r.gitleaks.error },
      bothCommitFile: r.both, sentryOnlyCommitFile: r.sentryOnly.length, gitleaksOnlyCommitFile: r.gitleaksOnly.length };
    if (!given) {
      out.scenarios = SCENARIOS.map(s => ({ ...s,
        sentry: r.sentry.findings.some(f => scenarioOf(dir, f.commit) === s.id),
        gitleaks: gl.some(f => scenarioOf(dir, f.commit) === s.id) }));
    }
    console.log(JSON.stringify(out, null, 2));
  } finally { if (!given) fs.rmSync(dir, { recursive: true, force: true }); }
}
const count = a => a.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
main().catch(e => { console.error(e); process.exit(1); });
