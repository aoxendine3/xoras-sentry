'use strict';
// Differential check: gitleaks' real detector (glref) vs Sentry's port, same fragments.
// Output is value-free: rule ids, positions and short SHA-256 of secrets only.
const fs = require('fs'), crypto = require('crypto'), { execFileSync } = require('child_process');
const E = require((process.env.SENTRY || process.cwd()) + '/packages/core/src/leak_rules/engine.cjs');
const cfg = E.loadRulePack(require((process.env.SENTRY || process.cwd()) + '/packages/core/src/leak_rules/gitleaks-rules.json'));
const h = (s) => crypto.createHash('sha256').update(Buffer.from(s, 'latin1')).digest('hex').slice(0, 16); // byte strings, as Go hashes them
const frags = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const ref = new Map(execFileSync(process.env.GLREF, { input: frags.map((f) => JSON.stringify(f)).join('\n') + '\n', maxBuffer: 1 << 30 })
  .toString().split('\n').filter(Boolean).map((l) => { const o = JSON.parse(l); return [o.id, o.f]; }));
const key = (x) => [x.rule, x.sl, x.el, x.sc, x.ec, x.s, x.m, (x.t || []).join(',')].join('|');
let same = 0, diff = 0; const byRule = {}; const examples = [];
const t0 = Date.now();
for (const f of frags) {
  const raw = Buffer.from(f.b64, 'base64');
  const tf = Date.now();
  const mine = E.detect(cfg, { raw, filePath: f.path, commit: f.commit, startLine: f.startLine || 0 }, { byteStrings: true }).map((g) => ({
    rule: g.ruleId, sl: g.startLine, el: g.endLine, sc: g.startColumn, ec: g.endColumn, s: h(g.secret), m: h(g.match), t: [...g.tags].sort() }));
  if (Date.now() - tf > 2000) process.stderr.write(`slow fragment ${f.id} ${f.path} ${Date.now() - tf} ms\n`);
  const a = (ref.get(f.id) || []).map(key).sort(), b = mine.map(key).sort();
  if (JSON.stringify(a) === JSON.stringify(b)) { same++; continue; }
  diff++;
  const onlyRef = a.filter((x) => !b.includes(x)), onlyMine = b.filter((x) => !a.includes(x));
  for (const x of onlyRef) { const r = x.split('|')[0]; byRule[r] = byRule[r] || { missed: 0, extra: 0 }; byRule[r].missed++; }
  for (const x of onlyMine) { const r = x.split('|')[0]; byRule[r] = byRule[r] || { missed: 0, extra: 0 }; byRule[r].extra++; }
  if (examples.length < 12) examples.push({ id: f.id, onlyGitleaks: onlyRef, onlySentry: onlyMine });
}
console.log(JSON.stringify({ fragments: frags.length, identical: same, different: diff, ms: Date.now() - t0, byRule, examples }, null, 1));
