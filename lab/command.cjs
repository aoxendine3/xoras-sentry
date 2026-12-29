'use strict';
// Sentry Command Center — data layer (lab test build). Local only, read-only.
// Wraps the shipping scanner, history and supply-chain audits without changing them and
// returns value-free reports: file, line, rule, engine and a severity the lab derives from the
// rule name. Secret values never leave this module. Only leak-rule context (already redacted by
// packages/core/src/leak_rules) is passed on, and it is redacted again here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { scanSource } = require('../packages/core/src/scanner.cjs');
const { getSecretPatterns } = require('../packages/core/src/policy.cjs');
const { auditHistory } = require('../packages/core/src/history.cjs');
const { auditGitHubWorkflow, auditPackageJson } = require('../packages/core/src/supply_chain.cjs');

const REPO = path.resolve(__dirname, '..');
const HOME = os.homedir();
const LEAK_ENGINE = 'gitleaks-rules';
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'tests', 'sandbox', 'infra', '.cache', 'target', '.venv', 'venv', '__pycache__']);
const MAX_INVENTORY = 5000;

// ---------- safety ----------
function insideHome(p) {
  const abs = path.resolve(String(p || ''));
  return abs === HOME || abs.startsWith(HOME + path.sep);
}
function allowedDir(p) {
  if (!p || !insideHome(p)) return false;
  try { return fs.statSync(path.resolve(p)).isDirectory(); } catch { return false; }
}
// Any run of 12+ token characters becomes <REDACTED>; long text is cut.
function redact(s, max = 160) {
  const out = String(s == null ? '' : s).replace(/[A-Za-z0-9+/=_\-]{12,}/g, '<REDACTED>');
  return out.length > max ? out.slice(0, max) + '…' : out;
}
// For prose (commit subjects, workflow steps, audit messages): only long mixed letter+digit runs,
// the shape of a token, are hidden, so ordinary words and package names stay readable.
function redactText(s, max = 160) {
  const out = String(s == null ? '' : s).replace(/[A-Za-z0-9+/=_\-]{20,}/g, m => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '<REDACTED>' : m));
  return out.length > max ? out.slice(0, max) + '…' : out;
}
function run(cmd, args, { cwd, timeout = 15000, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, timeout, maxBuffer, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, timedOut: Boolean(err.killed && err.signal), error: (String(stderr || err.message).trim().split('\n')[0] || 'failed').slice(0, 240), stdout: stdout || '' });
      else resolve({ ok: true, stdout });
    });
  });
}

// ---------- severity (lab-derived from rule name; documented in the UI) ----------
const CRITICAL_RE = /private.?key|pem|aws|gcp|google.?cloud|azure|stripe|github|gitlab|slack|openai|anthropic|twilio|sendgrid|npm.?access|pypi|heroku|digitalocean|database|db.?uri|postgres|mongodb|jwt.?secret|1password|hashicorp|vault/i;
function severityOf(f) {
  const type = String(f.type || f.error || '');
  if (f.cat === 'undocumented-env' || f.cat === 'schema') return 'low';
  if (f.cat !== 'secret') {
    const s = String(f.severity || '').toUpperCase();
    return s === 'CRITICAL' ? 'critical' : s === 'HIGH' ? 'high' : s === 'LOW' ? 'low' : 'medium';
  }
  if (/^(Generic|Entropy|generic-api-key)$/i.test(type)) return 'medium';
  if (CRITICAL_RE.test(type)) return 'critical';
  return 'high';
}
const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
const maxSev = list => list.reduce((m, s) => (SEV_RANK[s] > SEV_RANK[m] ? s : m), 'low');

function extOf(file) {
  const b = path.basename(String(file || ''));
  if (/^\.env/.test(b)) return '.env';
  if (b === 'Dockerfile') return 'Dockerfile';
  const e = path.extname(b).toLowerCase();
  return e || '(none)';
}
function topDir(file) { const parts = String(file || '').split('/'); return parts.length > 1 ? parts[0] : '(root)'; }

function normalize(f, cat) {
  const leak = f.engine === LEAK_ENGINE;
  const trace = f.trace && typeof f.trace === 'object' ? f.trace : null;
  const o = {
    cat, engine: leak ? LEAK_ENGINE : 'sentry', type: String(f.type || f.error || 'UNDOCUMENTED_ENV'),
    file: String(f.file || '').replace(/\\/g, '/'), line: typeof f.line === 'number' ? f.line : null,
    var: f.var || undefined,
    // leak-rule description is the rule's own text (no value); native traces can quote values, so they are not passed on
    description: leak && trace ? redact(trace.description, 220)
      : cat !== 'secret' && typeof f.trace === 'string' ? redactText(f.trace, 220) : undefined,
    context: leak && trace && trace.context ? redact(trace.context) : undefined,
    entropy: leak && trace && typeof trace.entropy === 'number' ? trace.entropy : undefined,
    tags: leak && trace && Array.isArray(trace.tags) ? trace.tags.slice(0, 6) : undefined,
    alsoMatchedBy: Array.isArray(f.alsoMatchedBy) ? f.alsoMatchedBy.slice(0, 8) : undefined,
  };
  if (f.severity) o.severity = f.severity;
  o.severity = severityOf({ ...o, severity: f.severity });
  o.ext = extOf(o.file);
  return o;
}

function count(list, key) {
  const m = new Map();
  for (const x of list) { const k = typeof key === 'function' ? key(x) : x[key]; m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].map(([k, n]) => ({ key: k, n })).sort((a, b) => b.n - a.n || String(a.key).localeCompare(String(b.key)));
}

function igSummary(ig) {
  if (!ig) return null;
  const ignored = Array.isArray(ig.ignored) ? ig.ignored : [];
  return { file: ig.file || '.gitleaksignore', entries: ig.entries, invalid: ig.invalid, unused: ig.unused, ignoredCount: ignored.length,
    ignored: ignored.slice(0, 60).map(f => ({ file: String(f.file || ''), line: f.line, type: f.type, commit: f.commit })) };
}

// ---------- file inventory (for the constellation) ----------
async function inventory(dir) {
  const files = [];
  const git = await run('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: dir, timeout: 8000 });
  let source = 'walk';
  if (git.ok && git.stdout) {
    source = 'git ls-files';
    for (const f of git.stdout.split('\0')) {
      if (!f || f.split('/').slice(0, -1).some(seg => SKIP_DIRS.has(seg))) continue;
      files.push(f);
      if (files.length >= MAX_INVENTORY) break;
    }
  } else {
    (function walk(d, rel, depth) {
      if (depth > 20 || files.length >= MAX_INVENTORY) return;
      let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      ents.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of ents) {
        if (files.length >= MAX_INVENTORY) return;
        if (SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r, depth + 1); else if (e.isFile()) files.push(r);
      }
    })(dir, '', 0);
  }
  files.sort();
  return { source, truncated: files.length >= MAX_INVENTORY, files, gitNote: git.ok ? null : git.error };
}

// ---------- scan ----------
async function scanReport(target) {
  target = path.resolve(target);
  if (!allowedDir(target)) throw new Error('target must be an existing directory inside your home folder');
  const t0 = Date.now();
  const res = await scanSource(target, new Map(), [], 0, target, null, { computeDigest: true });
  const ms = Date.now() - t0;
  const findings = [
    ...(res.hardcodedSecrets || []).map(f => normalize(f, 'secret')),
    ...(res.supplyChainFindings || []).map(f => normalize(f, 'supply-chain')),
    ...(res.workflowFindings || []).map(f => normalize(f, 'workflow')),
    ...(res.skillFindings || []).map(f => normalize(f, 'skill')),
    ...(res.schemaViolations || []).map(f => normalize(f, 'schema')),
    ...(res.hallucinations || []).map(f => normalize(f, 'undocumented-env')),
  ];
  findings.sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || a.file.localeCompare(b.file) || (a.line || 0) - (b.line || 0));
  findings.forEach((f, i) => { f.id = i; });
  const inv = await inventory(target);
  const st = res.stats || {};
  const skipped = st.skipped ? { ...st.skipped, sentryIgnore: (st.skipped.sentryIgnore || []).length, sentryIgnoreSample: (st.skipped.sentryIgnore || []).slice(0, 12) } : null;
  const secrets = findings.filter(f => f.cat === 'secret');
  return {
    kind: 'scan', target, ranAt: new Date().toISOString(), ms,
    stats: {
      filesScanned: st.filesScanned, bytesScanned: st.bytesScanned, directoriesVisited: st.directoriesVisited,
      leakRules: st.leakRules || null, skipped, gitleaksIgnore: igSummary(st.gitleaksIgnore), contentMerkleSha256: st.contentMerkleSha256 || null,
    },
    totals: { findings: findings.length, secrets: secrets.length, bySeverity: Object.fromEntries(['critical', 'high', 'medium', 'low'].map(s => [s, findings.filter(f => f.severity === s).length])) },
    byEngine: count(secrets, 'engine'),
    byCategory: count(findings, 'cat'),
    byRule: count(secrets, 'type').slice(0, 40).map(r => ({ ...r, engine: (secrets.find(f => f.type === r.key) || {}).engine })),
    byExt: count(findings, 'ext').slice(0, 24),
    byDir: count(findings, f => topDir(f.file)).slice(0, 24),
    filesByExt: count(inv.files, f => extOf(f)).slice(0, 24),
    findings,
    inventory: { source: inv.source, truncated: inv.truncated, total: inv.files.length, files: inv.files },
  };
}

// ---------- history ----------
async function historyReport(target) {
  target = path.resolve(target);
  if (!allowedDir(target)) throw new Error('target must be an existing directory inside your home folder');
  const probe = await run('git', ['rev-parse', '--show-toplevel'], { cwd: target, timeout: 15000 });
  if (!probe.ok) {
    throw new Error(probe.timedOut
      ? 'git did not answer within 15 s. On an iCloud Desktop folder this usually means .git files are evicted; open the repo from a local copy.'
      : `not a git repository (${probe.error})`);
  }
  // History reads whole repositories: the folder must be the repository's own root, not a folder
  // that happens to sit inside another repository (for example a home folder that is itself a repo).
  const top = fs.realpathSync(probe.stdout.trim()), here = fs.realpathSync(target);
  if (top !== here) throw new Error(`not a git repository: this folder sits inside the repository at ${top.replace(HOME, '~')}; choose that folder or a repository's own root`);
  const t0 = Date.now();
  const [log, refs, merges] = await Promise.all([
    run('git', ['log', '--all', '--format=%H%x1f%ct%x1f%P%x1f%s'], { cwd: target, timeout: 180000 }),
    run('git', ['for-each-ref', '--format=%(refname)'], { cwd: target, timeout: 15000 }),
    run('git', ['rev-list', '--all', '--merges', '--count'], { cwd: target, timeout: 60000 }),
  ]);
  if (!log.ok) throw new Error(log.timedOut ? 'git log did not finish within 180 s (iCloud may be downloading .git objects)' : `git log failed: ${log.error}`);
  const commits = new Map();
  for (const line of log.stdout.split('\n')) {
    if (!line) continue;
    const [sha, ct, parents, subject] = line.split('\x1f');
    commits.set(sha, { sha, sha7: sha.slice(0, 7), t: Number(ct) * 1000, merge: (parents || '').trim().split(/\s+/).filter(Boolean).length > 1, subject: redactText(subject, 90), findings: 0, sev: null });
  }
  const raw = await auditHistory(target, getSecretPatterns(target));
  const ms = Date.now() - t0;
  const findings = raw.map((f, i) => {
    const c = commits.get(f.commitSha) || null;
    const n = normalize(f, 'secret');
    const via = f.via === 'ast' ? 'ast' : c && c.merge ? 'merge-resolution' : 'diff';
    return { ...n, id: i, commit: f.commit, commitSha: f.commitSha, via, t: c ? c.t : null, subject: c ? c.subject : '' };
  });
  for (const f of findings) {
    const c = commits.get(f.commitSha); if (!c) continue;
    c.findings++; c.sev = c.sev ? maxSev([c.sev, f.severity]) : f.severity;
  }
  const all = [...commits.values()].sort((a, b) => a.t - b.t);
  // timeline buckets: week if span < 1 year, else month
  const timeline = buildTimeline(all, findings);
  // ring: every commit with findings, every merge, the rest sampled evenly to at most 1200 beads
  const keep = all.filter(c => c.findings || c.merge);
  const rest = all.filter(c => !c.findings && !c.merge);
  const room = Math.max(0, 1200 - keep.length), step = rest.length > room ? rest.length / Math.max(1, room) : 1;
  const sampled = []; for (let i = 0; i < rest.length && sampled.length < room; i += step) sampled.push(rest[Math.floor(i)]);
  const ring = [...keep, ...sampled].sort((a, b) => a.t - b.t);
  return {
    kind: 'history', target, ranAt: new Date().toISOString(), ms,
    meta: {
      commitsTotal: raw.commitsTotal ?? all.length, commitsScanned: raw.commitsScanned ?? null, hunksScanned: raw.hunksScanned ?? null,
      jsFilesParsed: raw.jsFilesParsed ?? 0, refs: refs.ok ? refs.stdout.split('\n').filter(Boolean).length : null,
      merges: merges.ok ? Number(merges.stdout.trim()) : all.filter(c => c.merge).length,
      gitleaksIgnore: igSummary(raw.gitleaksIgnore), gitError: raw.gitError || null,
      first: all.length ? all[0].t : null, last: all.length ? all[all.length - 1].t : null,
    },
    totals: {
      findings: findings.length,
      bySeverity: Object.fromEntries(['critical', 'high', 'medium', 'low'].map(s => [s, findings.filter(f => f.severity === s).length])),
      byVia: count(findings, 'via'), byEngine: count(findings, 'engine'), commitsWithFindings: all.filter(c => c.findings).length,
    },
    byRule: count(findings, 'type').slice(0, 30),
    byFile: count(findings, 'file').slice(0, 30),
    timeline, ring, ringSampled: ring.length < all.length,
    findings,
  };
}

function buildTimeline(commits, findings) {
  if (!commits.length) return { unit: 'week', buckets: [] };
  const first = commits[0].t, last = commits[commits.length - 1].t;
  const unit = last - first > 400 * 86400e3 ? 'month' : last - first > 21 * 86400e3 ? 'week' : 'day';
  const key = t => {
    const d = new Date(t);
    if (unit === 'month') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return unit === 'week' ? day - ((d.getUTCDay() + 6) % 7) * 86400e3 : day;
  };
  const next = k => { const d = new Date(k); return unit === 'month' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) : k + (unit === 'week' ? 7 : 1) * 86400e3; };
  const m = new Map();
  for (let k = key(first); k <= key(last); k = next(k)) m.set(k, { t: k, commits: 0, critical: 0, high: 0, medium: 0, low: 0 });
  for (const c of commits) { const b = m.get(key(c.t)); if (b) b.commits++; }
  for (const f of findings) { if (f.t == null) continue; const b = m.get(key(f.t)); if (b) b[f.severity]++; }
  return { unit, buckets: [...m.values()] };
}

// ---------- CI/CD ----------
function parseWorkflow(text) {
  // Minimal, dependency-free reader for the parts we show: name, on, permissions, jobs, steps.
  const lines = text.split('\n');
  const wf = { name: null, on: [], permissions: null, jobs: [] };
  let section = null, job = null, step = null, onIndent = -1;
  const val = s => s.replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const ind = raw.length - raw.trimStart().length; const t = raw.trim();
    if (ind === 0) {
      section = null; job = null; step = null;
      let m;
      if ((m = /^name:\s*(.+)$/.exec(t))) wf.name = val(m[1]);
      else if ((m = /^(on|"on"|'on'):\s*(.*)$/.exec(t))) {
        section = 'on'; onIndent = -1;
        const v = m[2].trim();
        if (v.startsWith('[')) wf.on = v.replace(/[[\]]/g, '').split(',').map(s => val(s)).filter(Boolean);
        else if (v) wf.on = [val(v)];
      } else if ((m = /^permissions:\s*(.*)$/.exec(t))) { section = 'permissions'; wf.permissions = m[1] ? val(m[1]) : {}; }
      else if (/^jobs:\s*$/.test(t)) section = 'jobs';
      continue;
    }
    if (section === 'on') {
      if (onIndent < 0) onIndent = ind;
      if (ind === onIndent) { const k = t.replace(/:.*$/, '').replace(/^-\s*/, ''); if (k) wf.on.push(val(k)); }
    } else if (section === 'permissions' && typeof wf.permissions === 'object') {
      const m = /^([\w-]+):\s*(.+)$/.exec(t); if (m && ind === 2) wf.permissions[m[1]] = val(m[2]);
    } else if (section === 'jobs') {
      if (ind === 2 && /^[\w.-]+:\s*$/.test(t)) { job = { id: t.slice(0, -1), name: null, runsOn: null, steps: [] }; wf.jobs.push(job); step = null; continue; }
      if (!job) continue;
      let m;
      if (ind === 4 && (m = /^name:\s*(.+)$/.exec(t))) job.name = val(m[1]);
      else if (ind === 4 && (m = /^runs-on:\s*(.+)$/.exec(t))) job.runsOn = val(m[1]);
      else if (/^-\s/.test(t) && ind >= 4 && ind <= 8) {
        step = { name: null, uses: null, run: null }; job.steps.push(step);
        const rest = t.slice(2).trim();
        if ((m = /^name:\s*(.+)$/.exec(rest))) step.name = val(m[1]);
        else if ((m = /^uses:\s*(.+)$/.exec(rest))) step.uses = val(m[1]);
        else if ((m = /^run:\s*(.*)$/.exec(rest))) step.run = val(m[1]);
      } else if (step && (m = /^(name|uses|run):\s*(.*)$/.exec(t))) {
        if (m[1] === 'run') step.run = val(m[2]) === '|' || val(m[2]) === '>' ? '' : val(m[2]);
        else step[m[1]] = val(m[2]);
      } else if (step && step.run === '' && ind > 6) step.run = t;
    }
  }
  return wf;
}
const isSentryStep = s => /xoras-sentry|secret-sentry|sentry\.cjs/i.test(`${s.run || ''} ${s.uses || ''}`) || /^\.\/?$/.test(s.uses || '');
const isPinned = uses => /@[0-9a-f]{40}\b/.test(uses || '');

async function ciReport(target) {
  target = path.resolve(target);
  if (!allowedDir(target)) throw new Error('target must be an existing directory inside your home folder');
  const wfDir = path.join(target, '.github', 'workflows');
  const workflows = [];
  if (fs.existsSync(wfDir)) {
    for (const f of fs.readdirSync(wfDir).filter(x => /\.ya?ml$/.test(x)).sort()) {
      const rel = `.github/workflows/${f}`;
      let text = ''; try { text = fs.readFileSync(path.join(wfDir, f), 'utf8'); } catch (e) { workflows.push({ file: rel, error: String(e.message) }); continue; }
      const wf = parseWorkflow(text);
      const steps = wf.jobs.flatMap(j => j.steps);
      const uses = steps.filter(s => s.uses && !s.uses.startsWith('./'));
      const audit = auditGitHubWorkflow(text, rel).map(x => normalize(x, 'workflow'));
      workflows.push({
        file: rel, name: wf.name || f, on: [...new Set(wf.on)], permissions: wf.permissions,
        jobs: wf.jobs.map(j => ({ id: j.id, name: j.name, runsOn: j.runsOn, steps: j.steps.map(s => ({ name: s.name ? redactText(s.name, 100) : null, uses: s.uses ? redactText(s.uses.replace(/@([0-9a-f]{40})\b/, (m, h) => '@' + h.slice(0, 12)), 120) : null, run: s.run ? redactText(s.run, 140) : null, sentry: isSentryStep(s), pinned: s.uses && !s.uses.startsWith('./') ? isPinned(s.uses) : null })) })),
        sentryGate: steps.some(isSentryStep), actions: uses.length, pinned: uses.filter(s => isPinned(s.uses)).length, audit,
      });
    }
  }
  const pkgs = [];
  const tryPkg = rel => { const p = path.join(target, rel); if (!fs.existsSync(p)) return; try { pkgs.push({ file: rel, findings: auditPackageJson(fs.readFileSync(p, 'utf8'), rel).map(x => normalize(x, 'supply-chain')) }); } catch (e) { pkgs.push({ file: rel, error: String(e.message) }); } };
  tryPkg('package.json');
  for (const group of ['packages', 'apps']) {
    const d = path.join(target, group); if (!fs.existsSync(d)) continue;
    for (const sub of fs.readdirSync(d).sort()) tryPkg(`${group}/${sub}/package.json`);
  }
  const runs = await ghRuns(target);
  return { kind: 'ci', target, ranAt: new Date().toISOString(), action: fs.existsSync(path.join(target, 'action.yml')), workflows, packages: pkgs, runs };
}

async function ghRuns(target) {
  const which = await run('gh', ['--version'], { timeout: 5000 });
  if (!which.ok) return { available: false, reason: 'gh is not installed' };
  // read-only: lists runs, writes nothing
  const r = await run('gh', ['run', 'list', '--limit', '25', '--json', 'databaseId,workflowName,status,conclusion,headBranch,event,createdAt,updatedAt,displayTitle,url'], { cwd: target, timeout: 20000 });
  if (!r.ok) {
    const e = String(r.error || '');
    const reason = r.timedOut ? 'gh did not answer within 20 s'
      : /base repo|no git remotes|not a git repository|none of the git remotes/i.test(e) ? 'no GitHub remote for this folder'
      : /auth|log ?in/i.test(e) ? 'gh is not signed in' : e.split('\n')[0].slice(0, 120);
    return { available: false, reason };
  }
  let list = []; try { list = JSON.parse(r.stdout); } catch { return { available: false, reason: 'gh returned unreadable output' }; }
  return { available: true, list: list.map(x => ({ id: x.databaseId, workflow: x.workflowName, status: x.status, conclusion: x.conclusion, branch: x.headBranch, event: x.event, createdAt: x.createdAt, updatedAt: x.updatedAt, title: redactText(x.displayTitle, 100), url: /^https:\/\/github\.com\//.test(x.url) ? x.url : null })) };
}

// ---------- parity ----------
function parityReport() {
  const readme = path.join(REPO, 'tools', 'leak_rules_parity', 'README.md');
  const pack = require('../packages/core/src/leak_rules/gitleaks-rules.json');
  const upstream = { project: pack.upstream.project, tag: pack.upstream.tag, commit: pack.upstream.commit, sha256: pack.upstream.sha256, license: pack.upstream.license, rules: pack.rules.length };
  let text = null;
  try {
    const sea = require('node:sea');
    if (sea.isSea()) text = sea.getAsset('parity/README.md', 'utf8');
  } catch (_e) { /* dev mode */ }
  if (!text && fs.existsSync(readme)) text = fs.readFileSync(readme, 'utf8');
  if (!text) return { available: false, upstream };
  const sec = text.split(/^## /m).find(s => /^Results/.test(s)) || '';
  const title = (sec.split('\n')[0] || '').trim();
  const rows = [];
  for (const line of sec.split('\n')) {
    const cells = line.split('|').map(c => c.trim()).filter((c, i, a) => i > 0 && i < a.length - 1);
    if (cells.length !== 4 || /^-+:?$/.test(cells[1]) || /^Corpus$/i.test(cells[0])) continue;
    const num = s => Number(String(s).replace(/[^0-9]/g, ''));
    rows.push({ corpus: cells[0], fragments: num(cells[1]), identical: num(cells[2]), different: num(cells[3]) });
  }
  const para = sec.split('\n\n').map(p => p.trim()).filter(p => p && !p.startsWith('|') && !p.startsWith(title));
  return { available: true, source: 'tools/leak_rules_parity/README.md', title, rows, notes: para.map(p => p.replace(/\s*\n\s*/g, ' ')), upstream,
    totals: { fragments: rows.reduce((a, r) => a + r.fragments, 0), identical: rows.reduce((a, r) => a + r.identical, 0), different: rows.reduce((a, r) => a + r.different, 0) } };
}

// ---------- rules ----------
function rulesReport() {
  const pack = require('../packages/core/src/leak_rules/gitleaks-rules.json');
  const native = getSecretPatterns(REPO).map(p => ({ id: p.name, engine: 'sentry', kind: p.name === 'Generic' ? 'assignment' : 'token shape',
    description: p.name === 'Generic' ? 'A secret-looking value assigned to a key, token, password or secret name.' : `${/^[AEIOU]/i.test(p.name) ? 'An' : 'A'} ${p.name.replace(/_/g, ' ')} credential, matched by the shape of the token itself.` }));
  native.push(
    { id: 'CLIENT_BOUNDARY_LEAK', engine: 'sentry', kind: 'AST', description: 'A server secret read in code that ships to the browser (parsed from the JS/TS syntax tree).' },
    { id: 'DYNAMIC_COMPUTED_CLIENT_LEAK', engine: 'sentry', kind: 'AST', description: 'A key split into pieces or computed at run time, rebuilt from the syntax tree.' },
    { id: 'Entropy', engine: 'sentry', kind: 'entropy', description: 'A long random-looking string with high Shannon entropy that no named rule claims.' });
  const leak = pack.rules.map(r => ({ id: r.id, engine: LEAK_ENGINE, description: r.description || '', keywords: (r.keywords || []).length, entropy: r.entropy || null, path: Boolean(r.path), kind: r.regex ? (r.path ? 'content + path' : 'content') : 'path' }));
  return { native, leak, upstream: { tag: pack.upstream.tag, commit: pack.upstream.commit } };
}

// ---------- folder picker ----------
function listDirs(p) {
  const abs = path.resolve(p || HOME);
  if (!allowedDir(abs)) throw new Error('folder must be inside your home folder');
  let ents = [];
  try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { throw new Error(`cannot read folder: ${e.code || e.message}`); }
  const dirs = ents.filter(e => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && e.name !== 'Library')
    .map(e => ({ name: e.name, repo: fs.existsSync(path.join(abs, e.name, '.git')) }))
    .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
  return { path: abs, home: HOME, parent: abs === HOME ? null : path.dirname(abs), repo: fs.existsSync(path.join(abs, '.git')), dirs };
}

// A throwaway repo with known (fake, seeded) leaks, inside the lab's own folder, so History can be tried anywhere.
function demoRepo() {
  const { buildRepo } = require('./history_repo.cjs');
  const dir = path.join(HOME, '.sentry-lab', 'demo-history');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  buildRepo(dir);
  // a merge whose resolution brings a key in, as a hand-edited conflict fix would (gitleaks skips merges)
  const g = (...a) => require('child_process').execFileSync('git', ['-c', 'user.name=Lab', '-c', 'user.email=lab@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, stdio: 'pipe' });
  try {
    g('merge', '--no-ff', '--no-commit', 'side');
    fs.writeFileSync(path.join(dir, 'merge.env'), `GH_TOKEN=${['gh', 'p_'].join('')}${'Q7xR2mVb9KpL4tWz8YcN3dFs6HjA1uEo0iGq'}\n`);
    g('add', '-A'); g('commit', '-q', '-m', 'merge side');
  } catch { /* the demo still works without the merge scenario */ }
  return { path: dir };
}

module.exports = { redactText, scanReport, historyReport, ciReport, parityReport, rulesReport, listDirs, demoRepo, parseWorkflow, severityOf, redact, allowedDir, insideHome };
