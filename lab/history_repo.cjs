'use strict';
// Sentry Lab (test build): builds a private, throwaway git repo with known leaks in its history,
// for a fair Sentry --history vs gitleaks comparison. Tokens are fake and seeded (see fixtures.cjs).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const crypto = require('crypto');

const AL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
function fake(tag, n, a = AL) { let o = '', i = 0; while (o.length < n) { for (const b of crypto.createHash('sha256').update(`hist:${tag}:${i++}`).digest()) if (o.length < n) o += a[b % a.length]; } return o; }
const j = (...p) => p.join('');

// Each scenario is a leak gitleaks or Sentry ought to report.
const SCENARIOS = [
  { id: 'removed-next-commit', what: 'Stripe key committed, then removed in the next commit (HEAD is clean)' },
  { id: 'deleted-file', what: 'GitHub PAT in a file that was later deleted' },
  { id: 'side-branch', what: 'AWS key on an unmerged side branch' },
  { id: 'old-commit', what: 'Anthropic key in an early commit, followed by 120 ordinary commits' },
  { id: 'still-present', what: 'Slack token still in the current tree' },
  { id: 'split-concat', what: 'Stripe key split across string concatenation' },
];

function buildRepo(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-lab-history-'))) {
  const g = (...a) => execFileSync('git', ['-c', 'user.name=Sentry Lab', '-c', 'user.email=lab@localhost', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'ignore' });
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
  const commit = (m, t) => { g('add', '-A'); g('commit', '-q', '--allow-empty', '-m', m, '--date', t); };
  g('init', '-q', '-b', 'main');
  let day = 1; const t = () => `2026-01-${String(1 + (day++ % 28)).padStart(2, '0')}T12:00:00Z`;
  w('README.md', '# history lab\n'); commit('init', t());
  w('config/ai.js', `module.exports = { anthropic: "${j('sk-', 'ant-', 'api03-', fake('old', 93), 'AA')}" };\n`); commit('old-commit: add ai config', t());
  w('config/ai.js', `module.exports = { anthropic: process.env.ANTHROPIC_API_KEY };\n`); commit('old-commit: read key from env', t());
  for (let i = 0; i < 120; i++) { w('log.txt', `entry ${i}\n`); commit(`filler ${i}`, t()); }
  w('src/pay.js', `const stripeKey = "${j('sk_', 'live_', fake('rm', 28))}";\nmodule.exports = stripeKey;\n`); commit('removed-next-commit: add pay', t());
  w('src/pay.js', `module.exports = process.env.STRIPE_SECRET_KEY;\n`); commit('removed-next-commit: use env', t());
  w('scripts/release.sh', `#!/bin/sh\nexport GH_TOKEN=${j('gh', 'p_', fake('del', 36))}\n`); commit('deleted-file: add release script', t());
  fs.rmSync(path.join(dir, 'scripts/release.sh')); commit('deleted-file: remove script', t());
  w('src/split.js', `const s = "${j('sk_', 'live_')}" + "${fake('split', 28)}";\nmodule.exports = s;\n`); commit('split-concat', t());
  w('ops/slack.yaml', `webhook_token: ${j('xox', 'b-', '1234567890', '12-', '1234567890', '123-', fake('slack', 24))}\n`); commit('still-present: slack', t());
  g('checkout', '-q', '-b', 'side');
  w('infra/aws.env', `AWS_ACCESS_KEY_ID=${j('AK', 'IA', fake('aws', 16, UP))}\n`); commit('side-branch: aws', t());
  g('checkout', '-q', 'main');
  return dir;
}

// Map a value-free finding (commit, file) to a scenario by commit message prefix.
function scenarioOf(dir, commit) {
  try { const m = execFileSync('git', ['log', '-1', '--format=%s', commit], { cwd: dir }).toString().trim(); return (SCENARIOS.find(s => m.startsWith(s.id)) || {}).id || null; } catch { return null; }
}

module.exports = { buildRepo, scenarioOf, SCENARIOS };
