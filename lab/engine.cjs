'use strict';
// Sentry Lab — TEST BUILD engine. Local only. Wraps the shipping scanner (packages/core) without
// changing it, and adds: fixture precision/recall, a deterministic receipt, a reproducibility check,
// and the DART cage lattice stage (run as-is from SSOT_Agentic_Brain).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { scanSource } = require('../packages/core/src/scanner.cjs');
const { getSecretPatterns } = require('../packages/core/src/policy.cjs');
const { auditHistory } = require('../packages/core/src/history.cjs');
const { FIXTURE_VERSION, cases, writeFixtures } = require('./fixtures.cjs');
const { plainAudit } = require('./measure_ast.cjs');

const REPO = path.resolve(__dirname, '..');
const LAB_VERSION = '0.1.0-test';
const BUILD_LABEL = 'Sentry Lab — test build';
const SSOT = path.resolve(REPO, '..', '..');
const DART_TEST = path.join(SSOT, 'tests', 'test_dart_cage_lattice.py');
const DART_DB = path.join(SSOT, 'core', 'memory', 'dart_db.py');
const DART_RECEIPT = path.join(SSOT, 'memory', 'catch_log', 'DART_CAGE_LATTICE_RECEIPT.json');
const LAB_KEY = path.join(os.homedir(), '.sentry-lab', 'receipt.key');

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

function versions() {
  // Static requires, so a bundler carries both files along (the Team app runs this engine from one binary).
  const root = require('../package.json');
  const ss = require('../packages/secret-sentry/package.json');
  const vendor = path.join(REPO, 'packages/core/vendor/acorn_bundle.cjs');
  const head = fs.existsSync(vendor) ? fs.readFileSync(vendor, 'utf8').slice(0, 200) : '';
  const m = head.match(/acorn@([\d.]+) & acorn-walk@([\d.]+)/);
  // Inside the one-binary Team app the vendor file is not on disk; the bundled parser still knows its own version.
  let bundled = null;
  if (!m) { try { bundled = require('../packages/core/vendor/acorn_bundle.cjs').acorn.version; } catch (_e) { bundled = null; } }
  return {
    lab: LAB_VERSION, label: BUILD_LABEL,
    'xoras-sentry': root.version, '@xorasprime/secret-sentry': ss.version,
    acorn: m ? m[1] : (bundled || 'unknown'), 'acorn-walk': m ? m[2] : 'unknown', acornSource: 'vendored bundle (packages/core/vendor/acorn_bundle.cjs)',
    node: process.version, fixtures: FIXTURE_VERSION,
  };
}

function rules() {
  const pats = getSecretPatterns(REPO);
  const list = pats.map(p => ({ name: p.name, regex: p.regex.source, layer: p.name === 'Generic' ? 'assignment' : 'token-shape' }));
  list.push({ name: 'CLIENT_BOUNDARY_LEAK', regex: "'use client' + process.env.X (X not NEXT_PUBLIC_)", layer: 'AST' });
  list.push({ name: 'DYNAMIC_COMPUTED_CLIENT_LEAK', regex: "'use client' + process.env[expr]", layer: 'AST' });
  list.push({ name: 'Entropy', regex: 'high-entropy string heuristic (entropy.cjs)', layer: 'entropy' });
  return { list, hash: sha256(JSON.stringify(list)) };
}

// Canonical, value-free view of findings: no secret values, no timings, no absolute paths.
function canonicalFindings(res) {
  const pick = (arr, cat) => (arr || []).map(f => ({ cat, file: String(f.file || '').replace(/\\/g, '/'), line: f.line, type: f.type || f.error || 'UNDOCUMENTED_ENV', var: f.var }));
  const all = [
    ...pick(res.hardcodedSecrets, 'secret'), ...pick(res.supplyChainFindings, 'supply-chain'),
    ...pick(res.workflowFindings, 'workflow'), ...pick(res.skillFindings, 'skill'),
    ...pick(res.schemaViolations, 'schema'), ...pick(res.hallucinations, 'undocumented-env'),
  ];
  all.sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  return all;
}

function labKey() {
  if (!fs.existsSync(LAB_KEY)) {
    fs.mkdirSync(path.dirname(LAB_KEY), { recursive: true, mode: 0o700 });
    fs.writeFileSync(LAB_KEY, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return fs.readFileSync(LAB_KEY, 'utf8').trim();
}

function makeReceipt(body) {
  const canonical = JSON.stringify(body);
  const digest = sha256(canonical);
  const hmac = crypto.createHmac('sha256', labKey()).update(canonical).digest('hex');
  return { digest, hmac, signer: 'HMAC-SHA256 (local lab key ~/.sentry-lab/receipt.key)' };
}

async function scanOnce(target) {
  const t0 = process.hrtime.bigint();
  const res = await scanSource(target, new Map(), [], 0, target, null, { computeDigest: true });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const findings = canonicalFindings(res);
  const r = rules();
  const v = versions();
  const body = { engine: { 'xoras-sentry': v['xoras-sentry'], acorn: v.acorn, lab: v.lab }, rulesHash: r.hash, contentMerkleSha256: res.stats.contentMerkleSha256, filesScanned: res.stats.filesScanned, findings };
  return { res, findings, ms, receipt: makeReceipt(body) };
}

function evaluate(findingsByFile, list, root) {
  // TP: an expected (file,line) hit by any finding (secret or boundary). FP: findings on negative files,
  // or on positive files at unexpected lines. Undocumented-env advisories are excluded (LOW, not a leak claim).
  let tp = 0, fn = 0, fp = 0; const perCase = [];
  for (const c of list) {
    const hits = (findingsByFile.get(c.file) || []);
    const lines = new Set(hits.map(h => h.line));
    const got = c.expected.filter(e => lines.has(e.line)).length;
    const extra = [...lines].filter(l => !c.expected.some(e => e.line === l)).length;
    tp += got; fn += c.expected.length - got; fp += extra;
    perCase.push({ id: c.id, file: c.file, why: c.why, expected: c.expected.length, detected: got, falsePositives: extra, pass: got === c.expected.length && extra === 0 });
  }
  const precision = tp + fp ? tp / (tp + fp) : 1, recall = tp + fn ? tp / (tp + fn) : 1;
  return { tp, fp, fn, precision, recall, perCase };
}

function byFile(arr, filterCats) {
  const m = new Map();
  for (const f of arr) { if (filterCats && !filterCats.includes(f.cat)) continue; const k = f.file; if (!m.has(k)) m.set(k, []); m.get(k).push(f); }
  return m;
}

async function fixtureEval() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-lab-fx-'));
  try {
    const list = writeFixtures(dir);
    const a = await scanOnce(dir);
    const sentry = evaluate(byFile(a.findings, ['secret']), list, dir);
    // Plain-pattern baseline: line patterns + regex env tracking, no AST.
    const patterns = getSecretPatterns(dir);
    const plain = [];
    for (const c of list) {
      const content = fs.readFileSync(path.join(dir, c.file), 'utf8');
      plainAudit(content, c.file, patterns).secrets.forEach(s => plain.push({ cat: 'secret', file: c.file, line: s.line, type: s.type }));
    }
    const baseline = evaluate(byFile(plain), list, dir);
    return { fixtureVersion: FIXTURE_VERSION, cases: list.length, sentry, baseline, receipt: a.receipt.digest };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function runScan(target, onStage = () => {}) {
  target = path.resolve(target);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error('target must be an existing directory');
  const stages = [];
  const stage = (id, label, data) => { const s = { id, label, ...data }; stages.push(s); onStage(s); };

  const r = rules();
  const first = await scanOnce(target);
  const second = await scanOnce(target);
  const res = first.res;
  const jsParsed = countJs(target);
  stage('files', 'Files', { count: res.stats.filesScanned, detail: `${res.stats.filesScanned} files, ${res.stats.bytesScanned} bytes, ${res.stats.directoriesVisited} dirs` });
  stage('parse', 'Parse (AST)', { count: jsParsed, detail: `${jsParsed} JS/TS files parsed with acorn ${versions().acorn}; others line-scanned` });
  stage('rules', 'Rules', { count: r.list.length, detail: `${r.list.length} rules, rules hash ${r.hash.slice(0, 12)}…` });
  const secrets = first.findings.filter(f => f.cat === 'secret').length;
  stage('findings', 'Findings', { count: first.findings.length, detail: `${secrets} secret/boundary, ${first.findings.length - secrets} other (supply chain, workflow, skill, schema, undocumented env)` });
  stage('receipt', 'Receipt', { count: 1, detail: `sha256 ${first.receipt.digest.slice(0, 16)}…` });

  const fx = await fixtureEval();
  return {
    label: BUILD_LABEL, versions: versions(), target, ranAt: new Date().toISOString(),
    runMs: Math.round(first.ms), rerunMs: Math.round(second.ms),
    stats: res.stats, rules: r, stages,
    findings: first.findings.map(f => ({ ...f })), // file/line/type only; values never leave the scanner
    receipt: first.receipt,
    reproducible: { same: first.receipt.digest === second.receipt.digest && first.receipt.hmac === second.receipt.hmac, first: first.receipt.digest, second: second.receipt.digest },
    fixtures: fx,
  };
}

function countJs(dir) {
  // Same skips as the shipping walker, and git-ignored files excluded when the target is a git work tree.
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', 'tests', 'sandbox', 'infra', '.cache', 'target', '.venv', 'venv', '__pycache__']);
  const isJs = f => /\.(c|m)?(j|t)sx?$/.test(f) && !path.basename(f).startsWith('._');
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString();
    return out.split('\0').filter(f => f && isJs(f) && !f.split('/').slice(0, -1).some(seg => skip.has(seg))).length;
  } catch { /* not a git work tree: walk */ }
  let n = 0;
  (function w(d, depth) {
    if (depth > 20) return;
    let e = []; try { e = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const x of e) {
      if (skip.has(x.name)) continue;
      const p = path.join(d, x.name);
      if (x.isDirectory()) w(p, depth + 1); else if (isJs(x.name)) n++;
    }
  })(dir, 0);
  return n;
}

function dartInfo() {
  const exists = fs.existsSync(DART_TEST);
  const ver = exists ? sha256(Buffer.concat([fs.readFileSync(DART_TEST), fs.existsSync(DART_DB) ? fs.readFileSync(DART_DB) : Buffer.alloc(0)])).slice(0, 12) : null;
  return { name: 'DART cage lattice (MERIDIAN Layer 1)', version: ver ? `content-${ver}` : 'missing', versionNote: 'DART has no semver; version is the SHA-256 of test_dart_cage_lattice.py + core/memory/dart_db.py', test: DART_TEST, receiptPath: DART_RECEIPT, present: exists };
}

function runDart() {
  return new Promise(resolve => {
    const info = dartInfo();
    if (!info.present) return resolve({ ...info, ok: false, error: 'DART test not found' });
    const t0 = Date.now(); let out = '';
    const p = spawn('python3', [DART_TEST], { cwd: SSOT });
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('close', code => {
      let receipt = null; try { receipt = readJson(DART_RECEIPT); } catch {}
      const checks = receipt ? receipt.checks : {};
      const passed = Object.values(checks).filter(v => v === true).length;
      resolve({ ...info, ok: code === 0, exitCode: code, ms: Date.now() - t0, checks, passed, total: Object.keys(checks).length, verdict: receipt && receipt.verdict, receiptSha256: fs.existsSync(DART_RECEIPT) ? sha256(fs.readFileSync(DART_RECEIPT)) : null, tail: out.split('\n').slice(-4).join('\n') });
    });
  });
}

// --history comparison against gitleaks (value-free: counts, commit ids, files, rule types).
function gitleaksRun(repo) {
  const rpt = path.join(os.tmpdir(), `sentry-lab-gl-${process.pid}.json`);
  const t0 = Date.now();
  try { execFileSync('gitleaks', ['git', repo, '--redact', '--no-banner', '--report-format', 'json', '--report-path', rpt, '--exit-code', '0'], { stdio: 'ignore' }); }
  catch { try { execFileSync('gitleaks', ['detect', '--source', repo, '--redact', '--no-banner', '--report-format', 'json', '--report-path', rpt, '--exit-code', '0'], { stdio: 'ignore' }); } catch (e) { return { error: String(e.message).slice(0, 200) }; } }
  const ms = Date.now() - t0;
  const raw = fs.existsSync(rpt) ? readJson(rpt) : []; fs.rmSync(rpt, { force: true });
  return { ms, findings: raw.map(f => ({ commit: String(f.Commit).slice(0, 7), file: f.File, rule: f.RuleID, line: f.StartLine })) };
}

async function historyCompare(repo) {
  const t0 = Date.now();
  const s = await auditHistory(repo, getSecretPatterns(repo));
  const sentry = { ms: Date.now() - t0, findings: s.map(f => ({ commit: f.commit, file: f.file, rule: f.type })) };
  const gitleaks = gitleaksRun(repo);
  const key = f => `${f.commit}|${f.file}`;
  const sk = new Set(sentry.findings.map(key)), gk = new Set((gitleaks.findings || []).map(key));
  return { repo: path.basename(repo), sentry, gitleaks, both: [...sk].filter(k => gk.has(k)).length, sentryOnly: [...sk].filter(k => !gk.has(k)), gitleaksOnly: [...gk].filter(k => !sk.has(k)) };
}

module.exports = { runScan, runDart, dartInfo, fixtureEval, historyCompare, versions, rules, BUILD_LABEL, LAB_VERSION };
