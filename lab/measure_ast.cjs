#!/usr/bin/env node
// Sentry Lab (test build): measure what the AST path finds that plain line patterns miss.
// Prints file:line:type only. Never prints secret values.
'use strict';
const fs = require('fs');
const path = require('path');
const { deepAudit, scanPolyglotText } = require('../packages/core/src/scanner.cjs');
const { getSecretPatterns } = require('../packages/core/src/policy.cjs');

const SKIP = process.env.LAB_CORPUS ? new Set(['.git', 'node_modules']) : new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'target', '.venv', 'venv', 'vendor']);
const EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']);

function* walk(dir, depth = 0) {
  if (depth > 12) return;
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (SKIP.has(e.name) || e.name.startsWith('._')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, depth + 1);
    else if (e.isFile() && EXTS.has(path.extname(e.name))) yield p;
  }
}

const ENV_RE = /process\.env(?:\.([A-Za-z_$][\w$]*)|\[\s*['"`]([^'"`]+)['"`]\s*\])/g;

function plainAudit(content, rel, patterns) {
  const secrets = [];
  scanPolyglotText(content, rel, patterns, secrets);
  const vars = new Map();
  const isClient = /^\s*['"]use client['"]/m.test(content.slice(0, 600));
  content.split('\n').forEach((line, i) => {
    ENV_RE.lastIndex = 0; let m;
    while ((m = ENV_RE.exec(line))) {
      const v = m[1] || m[2];
      vars.set(v, { line: i + 1 });
      if (isClient && !v.startsWith('NEXT_PUBLIC_')) secrets.push({ file: rel, line: i + 1, type: 'CLIENT_BOUNDARY_LEAK' });
    }
  });
  return { secrets, vars };
}

function measure(roots) {
  const patterns = getSecretPatterns(process.cwd());
  const out = { roots: [], files: 0, parseFallbacks: 0, ms: { ast: 0, plain: 0 }, astOnly: [], plainOnly: [], both: 0, varsAstOnly: [], varsPlainOnly: [], varsBoth: 0 };
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    out.roots.push(root);
    for (const f of walk(root)) {
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (process.platform === 'darwin' && st.size > 0 && st.blocks === 0) { out.skippedDataless = (out.skippedDataless || 0) + 1; continue; }
      let content; try { content = fs.readFileSync(f, 'utf8'); } catch { continue; }
      if (content.length > 2 * 1024 * 1024) continue;
      out.files++;
      const rel = path.relative(path.dirname(root), f);
      const aSec = [], aVars = new Map();
      let t = process.hrtime.bigint();
      deepAudit(content, aVars, aSec, rel, patterns);
      out.ms.ast += Number(process.hrtime.bigint() - t) / 1e6;
      t = process.hrtime.bigint();
      const p = plainAudit(content, rel, patterns);
      out.ms.plain += Number(process.hrtime.bigint() - t) / 1e6;
      const key = s => `${s.line}|${s.type}`;
      const aK = new Set(aSec.map(key)), pK = new Set(p.secrets.map(key));
      for (const s of aSec) if (!pK.has(key(s))) out.astOnly.push({ file: rel, line: s.line, type: s.type });
      for (const s of p.secrets) if (!aK.has(key(s))) out.plainOnly.push({ file: rel, line: s.line, type: s.type });
      for (const k of aK) if (pK.has(k)) out.both++;
      for (const [v, meta] of aVars) { if (p.vars.has(v)) out.varsBoth++; else out.varsAstOnly.push({ file: rel, line: meta.line, var: v }); }
      for (const [v, meta] of p.vars) if (!aVars.has(v)) out.varsPlainOnly.push({ file: rel, line: meta.line, var: v });
    }
  }
  out.ms.ast = Math.round(out.ms.ast); out.ms.plain = Math.round(out.ms.plain);
  return out;
}

module.exports = { measure, plainAudit };
if (require.main === module) {
  const roots = process.argv.slice(2).map(r => path.resolve(r));
  console.log(JSON.stringify(measure(roots), null, 2));
}
