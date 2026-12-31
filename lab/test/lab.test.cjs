'use strict';
// Sentry Lab (test build) tests. Run: npm run lab:test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const engine = require('../engine.cjs');
const { cases, writeFixtures } = require('../fixtures.cjs');
const { measure } = require('../measure_ast.cjs');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-lab-test-'));
// every generated token body, so we can prove no value ever appears in output
function tokenBodies() {
  const dir = tmp();
  try {
    writeFixtures(dir);
    const out = [];
    for (const c of cases()) for (const m of fs.readFileSync(path.join(dir, c.file), 'utf8').matchAll(/[A-Za-z0-9]{14,}/g)) out.push(m[0]);
    return out.filter(t => !/^(module|exports|production|STRIPE_SECRET_KEY|ANTHROPIC_API_KEY|NEXT_PUBLIC_API_URL|EMPTY_SHA256)/.test(t) && !/^e3b0c442/.test(t));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('fixture set: Sentry precision 1.0, recall 12/12; plain baseline recall 8/12', async () => {
  const fx = await engine.fixtureEval();
  assert.strictEqual(fx.cases, 18);
  assert.deepStrictEqual([fx.sentry.tp, fx.sentry.fp, fx.sentry.fn], [12, 0, 0]);
  assert.deepStrictEqual([fx.baseline.tp, fx.baseline.fp, fx.baseline.fn], [8, 0, 4]);
  assert.deepStrictEqual(fx.sentry.perCase.filter(c => !c.pass).map(c => c.id), []);
  const plainMiss = fx.baseline.perCase.filter(c => !c.pass).map(c => c.id).sort();
  assert.deepStrictEqual(plainMiss, ['client-computed', 'client-destructure', 'concat-split', 'template-split']);
});

test('scan receipt is reproducible, and changes when input changes', async () => {
  const dir = tmp();
  try {
    writeFixtures(dir);
    const a = await engine.runScan(dir);
    assert.ok(a.reproducible.same, 'same input must give the same receipt');
    const b = await engine.runScan(dir);
    assert.strictEqual(a.receipt.digest, b.receipt.digest);
    fs.appendFileSync(path.join(dir, 'src/hash.js'), '// edit\n');
    const c = await engine.runScan(dir);
    assert.notStrictEqual(a.receipt.digest, c.receipt.digest, 'edited input must change the receipt');
    assert.deepStrictEqual(a.stages.map(s => s.id), ['files', 'parse', 'rules', 'findings', 'receipt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no secret value ever appears in scan output, fixture output or measurement output', async () => {
  const bodies = tokenBodies();
  assert.ok(bodies.length >= 8);
  const dir = tmp();
  try {
    writeFixtures(dir);
    const blob = JSON.stringify(await engine.runScan(dir)) + JSON.stringify(measure([dir]));
    for (const t of bodies) assert.ok(!blob.includes(t), 'a fixture token leaked into output');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('DART stage is wired under its own name, with a content version', (t) => {
  const d = engine.dartInfo();
  assert.strictEqual(d.name, 'DART cage lattice (MERIDIAN Layer 1)');
  if (!d.present) {
    assert.strictEqual(d.version, 'missing', 'an absent suite must be reported as missing');
    return t.skip('DART suite is private and not in this repo');
  }
  assert.match(d.version, /^content-[0-9a-f]{12}$/);
});

test('server: local only, labelled test build, refuses targets outside home', async () => {
  process.env.SENTRY_LAB_PORT = String(43000 + (process.pid % 1000));
  delete require.cache[require.resolve('../sentry-lab.cjs')];
  const lab = require('../sentry-lab.cjs');
  assert.strictEqual(lab.allowedTarget('/etc'), false);
  const port = Number(process.env.SENTRY_LAB_PORT);
  const server = lab.serve();
  await new Promise(r => server.once('listening', r));
  try {
    assert.strictEqual(server.address().address, '127.0.0.1');
    const get = p => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res({ code: r.statusCode, b })); }).on('error', rej));
    const info = await get('/api/info');
    assert.strictEqual(JSON.parse(info.b).label, 'Sentry Lab — test build');
    assert.match((await get('/')).b, /TEST BUILD/);
    assert.strictEqual((await get('/../package.json')).code, 404);
    const post = body => new Promise((res, rej) => { const q = http.request({ host: '127.0.0.1', port, path: '/api/scan', method: 'POST', headers: { 'Content-Type': 'application/json' } }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res({ code: r.statusCode, b })); }); q.on('error', rej); q.end(JSON.stringify(body)); });
    assert.strictEqual((await post({ target: '/etc' })).code, 400);
  } finally { server.close(); }
});

test('history: generated repo gives the documented Sentry vs gitleaks matrix', { skip: !hasGitleaks() && 'gitleaks not installed' }, async () => {
  const { buildRepo, scenarioOf } = require('../history_repo.cjs');
  const dir = buildRepo();
  try {
    const r = await engine.historyCompare(dir);
    const hit = list => [...new Set(list.map(f => scenarioOf(dir, f.commit)))].filter(Boolean).sort();
    // history also parses each JS/TS file as each commit left it, so the split key is found there too
    assert.deepStrictEqual(hit(r.sentry.findings), ['deleted-file', 'old-commit', 'removed-next-commit', 'side-branch', 'split-concat', 'still-present']);
    assert.deepStrictEqual(hit(r.gitleaks.findings), ['deleted-file', 'old-commit', 'removed-next-commit', 'side-branch', 'still-present']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function hasGitleaks() { try { require('child_process').execFileSync('gitleaks', ['version'], { stdio: 'ignore' }); return true; } catch { return false; } }

// ---------------- Command Center (lab/command.cjs + /api/cc/*) ----------------
const cc = require('../command.cjs');
const homeTmp = ({ git = true } = {}) => {
  const base = path.join(os.homedir(), '.sentry-lab', 'test'); fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'cc-'));
  // its own (empty) repo, so git questions stay inside it even if a parent folder is a repo
  if (git) gitInit(dir);
  return dir;
};
// writeFixtures empties the folder, .git included, so the repo is made again afterwards
const gitInit = dir => require('child_process').execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
const fixturesIn = dir => { writeFixtures(dir); gitInit(dir); };

test('command center: scan report is value-free, split by engine, with inventory and coverage', async () => {
  const bodies = tokenBodies();
  const dir = homeTmp();
  try {
    fixturesIn(dir);
    const r = await cc.scanReport(dir);
    assert.strictEqual(r.kind, 'scan');
    assert.ok(r.totals.secrets >= 12, 'fixture secrets are found');
    assert.ok(r.stats.leakRules && r.stats.leakRules.rules === 222, 'leak rules stats are passed through');
    assert.ok(r.stats.skipped && typeof r.stats.skipped.sentryIgnore === 'number');
    assert.ok(r.byEngine.every(e => ['sentry', 'gitleaks-rules'].includes(e.key)));
    assert.ok(r.findings.every(f => ['critical', 'high', 'medium', 'low'].includes(f.severity)));
    assert.ok(r.inventory.files.length >= r.stats.filesScanned - 2 && r.inventory.files.every(f => !path.isAbsolute(f)));
    // native traces can quote values, so they must never be passed on
    assert.ok(r.findings.filter(f => f.engine === 'sentry' && f.cat === 'secret').every(f => f.context === undefined));
    const blob = JSON.stringify(r);
    for (const t of bodies) assert.ok(!blob.includes(t), 'a fixture token leaked into the scan report');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('command center: history report finds every scenario, flags merge and AST finds, leaks no value', async () => {
  const { buildRepo } = require('../history_repo.cjs');
  const dir = homeTmp({ git: false });
  try {
    buildRepo(dir);
    // add a merge whose resolution introduces a key, as a hand-edited conflict fix would
    const g = (...a) => require('child_process').execFileSync('git', ['-c', 'user.name=Lab', '-c', 'user.email=lab@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, stdio: 'pipe' });
    g('merge', '--no-ff', '--no-commit', 'side');
    fs.writeFileSync(path.join(dir, 'merge.env'), `GH_TOKEN=${['gh', 'p_'].join('')}${'Q7xR2mVb9KpL4tWz8YcN3dFs6HjA1uEo0iGq'}\n`);
    g('add', '-A'); g('commit', '-q', '-m', 'merge side');
    const r = await cc.historyReport(dir);
    assert.strictEqual(r.kind, 'history');
    assert.ok(r.meta.commitsTotal >= 130 && r.meta.refs >= 2 && r.meta.merges >= 1);
    const files = new Set(r.findings.map(f => f.file));
    for (const f of ['config/ai.js', 'src/pay.js', 'scripts/release.sh', 'infra/aws.env', 'ops/slack.yaml', 'src/split.js', 'merge.env']) assert.ok(files.has(f), `history misses ${f}`);
    assert.ok(r.findings.some(f => f.via === 'merge-resolution' && f.file === 'merge.env'), 'merge-resolution find is called out');
    assert.ok(r.findings.some(f => f.via === 'ast' && f.file === 'src/split.js'), 'AST find is called out');
    assert.ok(r.timeline.buckets.length > 0 && r.ring.length > 0 && r.findings.every(f => typeof f.t === 'number'));
    const blob = JSON.stringify(r);
    assert.ok(!blob.includes('Q7xR2mVb9KpL4tWz8YcN3dFs6HjA1uEo0iGq'), 'merge key leaked');
    for (const t of tokenBodies()) assert.ok(!blob.includes(t));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('command center: history refuses a folder that is not a repository root, with a plain reason', async () => {
  const dir = homeTmp();
  const sub = path.join(dir, 'sub'); fs.mkdirSync(sub);
  try { await assert.rejects(cc.historyReport(sub), /not a git repository/); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('command center: CI report reads workflows, marks the Sentry gate and unpinned actions', async () => {
  const dir = homeTmp();
  try {
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.github', 'workflows', 'gate.yml'), [
      'name: Gate', 'on: [push, pull_request]', 'permissions:', '  contents: read', 'jobs:', '  scan:', '    runs-on: ubuntu-latest', '    steps:',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4', '      - name: Unpinned', '        uses: some/action@v3',
      '      - name: Sentry', '        run: npx xoras-sentry . --secrets-only', ''].join('\n'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { lodahs: '1.0.0' } }));
    const r = await cc.ciReport(dir);
    assert.strictEqual(r.workflows.length, 1);
    const w = r.workflows[0];
    assert.deepStrictEqual([w.name, w.on, w.sentryGate, w.actions, w.pinned], ['Gate', ['push', 'pull_request'], true, 2, 1]);
    assert.deepStrictEqual(w.permissions, { contents: 'read' });
    assert.ok(w.audit.some(f => f.type === 'WORKFLOW_UNPINNED_ACTION'));
    assert.strictEqual(r.packages[0].file, 'package.json');
    assert.ok(typeof r.runs.available === 'boolean');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('command center: parity and rules come from the repo files, not from constants', () => {
  const p = cc.parityReport();
  assert.ok(p.available);
  assert.deepStrictEqual(p.rows.map(r => r.fragments), [6770, 57564, 25584, 122346]);
  assert.strictEqual(p.totals.different, 0);
  assert.strictEqual(p.upstream.rules, 222);
  const r = cc.rulesReport();
  assert.strictEqual(r.leak.length, 222);
  assert.ok(r.native.length > 5);
});

test('command center: redaction and severity', () => {
  assert.strictEqual(cc.redact('key = "abcD' + 'EF123456ghiJKL"'), 'key = "<REDACTED>"');
  assert.strictEqual(cc.redactText('Run xoras-sentry audit'), 'Run xoras-sentry audit');
  assert.match(cc.redactText('token Ab3dEf6hIj9kLm2nOp5qRs'), /<REDACTED>/);
  assert.strictEqual(cc.severityOf({ cat: 'secret', type: 'PEM_Private_Key' }), 'critical');
  assert.strictEqual(cc.severityOf({ cat: 'secret', type: 'generic-api-key' }), 'medium');
  assert.strictEqual(cc.severityOf({ cat: 'secret', type: 'XORAS_INTERNAL_KEY' }), 'high');
  assert.strictEqual(cc.severityOf({ cat: 'undocumented-env', type: 'X' }), 'low');
  assert.strictEqual(cc.severityOf({ cat: 'workflow', severity: 'HIGH' }), 'high');
});

test('server: command center endpoints are home-only, host-checked and same-origin', async () => {
  const port = 44000 + (process.pid % 1000);
  process.env.SENTRY_LAB_PORT = String(port);
  delete require.cache[require.resolve('../sentry-lab.cjs')];
  const lab = require('../sentry-lab.cjs');
  const server = lab.serve();
  await new Promise(r => server.once('listening', r));
  const req = (method, p, body, headers = {}) => new Promise((res, rej) => {
    const q = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', ...headers } }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => res({ code: r.statusCode, b })); });
    q.on('error', rej); q.end(body ? JSON.stringify(body) : undefined);
  });
  const dir = homeTmp();
  try {
    assert.match((await req('GET', '/')).b, /TEST BUILD/);
    assert.match((await req('GET', '/lab')).b, /Sentry Lab/);
    assert.strictEqual((await req('GET', '/api/dirs?path=/etc')).code, 400);
    const d = JSON.parse((await req('GET', '/api/dirs')).b);
    assert.strictEqual(d.path, os.homedir()); assert.ok(Array.isArray(d.dirs));
    for (const p of ['/api/cc/scan', '/api/cc/history', '/api/cc/ci']) assert.strictEqual((await req('POST', p, { target: '/etc' })).code, 400, p);
    assert.strictEqual((await req('POST', '/api/cc/scan', { target: dir }, { Origin: 'http://evil.example' })).code, 403);
    assert.strictEqual((await req('GET', '/api/info', null, { Host: 'evil.example:' + port })).code, 421);
    fixturesIn(dir);
    const scan = await req('POST', '/api/cc/scan', { target: dir });
    assert.strictEqual(scan.code, 200);
    assert.ok(JSON.parse(scan.b).totals.secrets >= 12);
    fs.mkdirSync(path.join(dir, 'sub'));
    const hist = await req('POST', '/api/cc/history', { target: path.join(dir, 'sub') });
    assert.strictEqual(hist.code, 422); assert.match(JSON.parse(hist.b).error, /not a git repository/);
    const par = JSON.parse((await req('GET', '/api/parity')).b);
    assert.strictEqual(par.totals.different, 0);
    assert.strictEqual(JSON.parse((await req('GET', '/api/rules')).b).leak.length, 222);
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('command center: every rule in the rules report says what it finds', () => {
  const r = cc.rulesReport();
  for (const x of [...r.native, ...r.leak]) assert.ok(typeof x.description === 'string' && x.description.length > 10, `rule ${x.id} has no description`);
  assert.ok(r.native.some(x => x.id === 'AWS' && x.description.startsWith('An AWS')));
});
