'use strict';
// Tests for the leak-rule layer: gitleaks v8.30.1's rule pack, run by Sentry's own
// engine. The exact-match proof against gitleaks itself (its 6,770 rule test cases,
// 57,564 fuzzed fragments, real files) is tools/leak_rules_parity/; these tests pin
// the behaviour so it cannot drift. Token-shaped strings are assembled at run time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadRulePack, detect, _internals } = require('../packages/core/src/leak_rules/engine.cjs');
const { translate } = require('../packages/core/src/leak_rules/re2js.cjs');
const leakRules = require('../packages/core/src/leak_rules/index.cjs');
const { scanSource } = require('../packages/core/src/scanner.cjs');
const goLocation = require('./leak_rules/location_oracle.cjs');

const pack = require('../packages/core/src/leak_rules/gitleaks-rules.json');
const cfg = loadRulePack(pack);
const j = (...p) => p.join('');
const body = (n, seed) => Array.from({ length: n }, (_, i) => 'Ab3Xk9Qz7Lm2Pw5Rt8Yv'[(i * 7 + seed) % 20]).join('');
const digits = (n, seed) => Array.from({ length: n }, (_, i) => String((i * 3 + seed) % 10)).join('');
const ghp = () => j('gh', 'p_', body(36, 4));
const rules = (raw, filePath = 'x.txt') => detect(cfg, { raw, filePath, startLine: 1 }).map((f) => [f.ruleId, f.startLine]);

test('rule pack is gitleaks v8.30.1, complete, with its MIT licence', () => {
    assert.strictEqual(pack.upstream.project, 'gitleaks');
    assert.strictEqual(pack.upstream.tag, 'v8.30.1');
    assert.match(pack.upstream.commit, /^[0-9a-f]{40}$/);
    assert.match(pack.upstream.licenseText, /MIT License/);
    assert.match(pack.upstream.licenseText, /Zachary Rice/);
    assert.strictEqual(cfg.rules.length, 222);
    assert.ok(cfg.rules.every((r) => r.regex || r.path));
});

test('every pattern in the pack translates, and unsupported syntax is refused, not guessed', () => {
    let n = 0;
    const all = [];
    for (const r of pack.rules) {
        if (r.regex) all.push(r.regex);
        if (r.path) all.push(r.path);
        for (const a of r.allowlists || []) all.push(...(a.regexes || []), ...(a.paths || []));
    }
    for (const a of [pack.allowlist, ...(pack.allowlists || [])].filter(Boolean)) all.push(...(a.regexes || []), ...(a.paths || []));
    for (const p of all) { new RegExp(translate(p).source); n++; }
    assert.ok(n >= 300, `translated ${n} patterns`);
    assert.throws(() => translate('(a)\\1'));      // backreferences: RE2 has none
    assert.throws(() => translate('a++'));          // possessive quantifiers
    assert.throws(() => translate('[\u00e9-\u00ff]')); // non-ASCII class ranges
});

test('Go regexp semantics: runes, case folding without folding bytes, \\s', () => {
    const re = new RegExp(translate('(?i)^caf.$').source);
    assert.ok(re.test(Buffer.from('CAF\u00e9', 'utf8').toString('latin1')), 'one non-ASCII rune is one "."');
    assert.ok(!new RegExp(translate('(?i)k').source).test('\u212a'), 'no Unicode folding of bytes');
    assert.ok(!new RegExp(translate('\\s').source).test('\v'), 'Go \\s has no \\v');
});

test('every byte string splits into runes one way only, as Go decodes UTF-8', () => {
    const whole = (p, str) => new RegExp('^(?:' + translate(p).source + ')$').test(str);
    const bytes = (str) => Buffer.from(str, 'utf8').toString('latin1');
    assert.strictEqual(whole('.', bytes('\u00e9')), true);
    assert.strictEqual(whole('..', bytes('\u00e9')), false, 'a valid 2-byte character is never two runes');
    assert.strictEqual(whole('..', '\xff\xfe'), true, 'stray bytes are one rune each');
    assert.strictEqual(whole('..', '\xc0\x80'), true, 'overlong forms are stray bytes');
    assert.strictEqual(whole('...', '\xed\xa0\x80'), true, 'encoded surrogates are stray bytes');
    assert.strictEqual(whole('.', bytes('\u{1f511}')), true);
    // a failing match over a long accented line: exponential before this rule
    const re = new RegExp(translate('%[0-9A-Fa-f]{2}(?:.*%[0-9A-Fa-f]{2})?').source, 'g');
    const t = Date.now();
    re.exec('%41' + bytes('\u00e9').repeat(200000) + 'x');
    assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
});

test('finds keys where Sentry\'s own patterns looked away: comments, unknown files, prose', () => {
    assert.deepStrictEqual(rules(`#!/bin/sh\n# old: ${ghp()}\necho hi\n`, 'deploy.sh'), [['github-pat', 2]]);
    assert.deepStrictEqual(rules(`slack = ${j('xo', 'xb-', digits(12, 1), '-', digits(12, 2), '-', body(24, 3))}\n`, 'notes.cfgx'), [['slack-bot-token', 1]]);
    assert.deepStrictEqual(rules(`Use key ${j('sk', '_live_', body(24, 5))} for billing\n`, 'README'), [['stripe-access-token', 1]]);
});

test('gitleaks allowlists, entropy floors and gitleaks:allow are honoured', () => {
    assert.deepStrictEqual(rules(`aws = ${j('AKIA', 'IOSFODNN7', 'EXAMPLE')}\n`), [], 'AWS documentation example key');
    assert.deepStrictEqual(rules(`t = ${ghp()} # gitleaks:allow\n`), []);
    assert.deepStrictEqual(rules(`t = ${ghp()}\n`, 'node_modules/pkg/index.js'), [], 'global path allowlist');
    assert.deepStrictEqual(rules(`t = ${j('gh', 'p_', 'a'.repeat(36))}\n`), [], 'below the rule\'s entropy floor');
});

test('decodes base64 and hex layers as gitleaks does', () => {
    const b64 = Buffer.from(`token=${ghp()}`).toString('base64');
    const f = detect(cfg, { raw: `blob: ${b64}\n`, filePath: 'x.txt', startLine: 1 });
    assert.deepStrictEqual(f.map((x) => x.ruleId), ['github-pat']);
    assert.ok(f[0].tags.includes('decoded:base64') && f[0].tags.includes('decode-depth:1'));
    const hex = Buffer.from(`token=${ghp()}`).toString('hex');
    assert.deepStrictEqual(rules(`h = ${hex}\n`).map((x) => x[0]), ['github-pat']);
});

test('path rules fire on binary key stores with no content', () => {
    assert.deepStrictEqual(detect(cfg, { raw: '', filePath: 'certs/server.p12', startLine: 1 }).map((x) => x.ruleId), ['pkcs12-file']);
});

test('line and column search is gitleaks\' location.go, exactly', () => {
    let seed = 1;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let t = 0; t < 200000; t++) {
        const len = Math.floor(rnd() * 40); let raw = '';
        for (let i = 0; i < len; i++) { const r = rnd(); raw += r < 0.25 ? '\n' : r < 0.3 ? '\r' : 'a'; }
        const nl = []; for (let i = raw.indexOf('\n'); i !== -1; i = raw.indexOf('\n', i + 1)) nl.push(i);
        const s = Math.floor(rnd() * (len + 2)), e = s + Math.floor(rnd() * (len - s + 2));
        assert.deepStrictEqual(_internals.location(nl, raw, s, e), goLocation(nl, raw, s, e), JSON.stringify({ raw, s, e }));
    }
});

test('hostile input stays fast: no rule can stall a scan', () => {
    const MB = 1 << 20;
    const everyKeyword = [...new Set(cfg.rules.flatMap((r) => r.keywords))].join(' ') + '\n';
    const t = Date.now();
    detect(cfg, { raw: 'access_key = \n'.repeat(MB / 14), filePath: 'x.txt', startLine: 1 });
    detect(cfg, { raw: 'api_key-'.repeat(MB / 8), filePath: 'x.txt', startLine: 1 });
    // every rule's keyword present, then 1 MB of word characters: 40 s before anchors
    detect(cfg, { raw: everyKeyword + 'abcdefghij'.repeat(MB / 10), filePath: 'x.txt', startLine: 1 });
    detect(cfg, { raw: everyKeyword + '0123456789abcdef'.repeat(MB / 16), filePath: 'x.txt', startLine: 1 });
    assert.ok(Date.now() - t < 10000, `4 MB of worst-case text took ${Date.now() - t} ms`);
});

test('one-pass keyword search finds exactly the keywords a per-keyword search finds', () => {
    const words = [...new Set(cfg.rules.flatMap((r) => r.keywords))];
    let seed = 5;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let t = 0; t < 2000; t++) {
        let s = '';
        for (let p = 0; p < 6; p++) {
            const w = words[Math.floor(rnd() * words.length)];
            s += rnd() < 0.5 ? w : w.slice(0, Math.max(1, Math.floor(rnd() * w.length)));
            s += ' _-'[Math.floor(rnd() * 3)];
        }
        const seen = cfg.keywordsPresent(s);
        for (const r of cfg.rules) {
            assert.strictEqual(r.keywordIds.some((id) => seen[id]), r.keywords.some((k) => s.includes(k)), `${r.id} on ${s}`);
        }
    }
});

test('anchored matching returns exactly what a full search returns, rule by rule', () => {
    const { findAllAnchored } = require('../packages/core/src/leak_rules/anchor.cjs');
    const anchored = cfg.rules.filter((r) => r.regex && r.regex.anchor);
    assert.ok(anchored.length >= 200, `${anchored.length} rules anchored`);
    let seed = 3;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const pieces = ['=', ': ', ' ', '\n', '"', "'", '-', '_', '.', 'Ab3', '9f2e', 'xyz', '\u00e9', 'KEY', 'token', 'secret'];
    const words = [...new Set(cfg.rules.flatMap((r) => r.keywords))];
    let matched = 0;
    for (let t = 0; t < 300; t++) {
        let s = '';
        for (let p = 0; p < 12; p++) {
            s += rnd() < 0.3 ? words[Math.floor(rnd() * words.length)] : pieces[Math.floor(rnd() * pieces.length)];
            if (rnd() < 0.3) s += body(8 + Math.floor(rnd() * 48), t + p);
        }
        s = Buffer.from(s, 'utf8').toString('latin1');
        const lower = s.replace(/[A-Z]+/g, (x) => x.toLowerCase());
        for (const r of anchored) {
            const a = _internals.findAll(r.regex.reG, s).map((x) => `${x[0]}:${x[1]}`).join();
            const b = findAllAnchored(r.regex.reY, r.regex.anchor, s, lower).map((x) => `${x[0]}:${x[1]}`).join();
            if (a) matched++;
            assert.strictEqual(b, a, `${r.id} on ${JSON.stringify(s)}`);
        }
    }
    assert.ok(matched > 50, `only ${matched} rule-by-text pairs matched; the check needs real matches`);
});

test('scanSource runs the rules on every text file and merges with Sentry\'s own findings', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-leakrules-'));
    try {
        fs.writeFileSync(path.join(dir, 'deploy.sh'), `#!/bin/sh\n# ${ghp()}\n`);
        fs.writeFileSync(path.join(dir, 'notes.cfgx'), `k = ${j('sk', '_live_', body(24, 5))}\n`);
        fs.writeFileSync(path.join(dir, 'app.js'), `module.exports = '${ghp()}';\n`);
        fs.writeFileSync(path.join(dir, 'server.p12'), Buffer.from([0x30, 0x82, 0, 0, 1, 2]));
        const res = await scanSource(dir, new Map(), [], 0, dir, null, {});
        const got = res.hardcodedSecrets.map((f) => [f.file, f.line, f.type, f.engine || 'native', (f.alsoMatchedBy || []).join(',')]).sort();
        assert.deepStrictEqual(got, [
            ['app.js', 1, 'GitHub_PAT', 'native', 'github-pat'],
            ['deploy.sh', 2, 'github-pat', 'gitleaks-rules', ''],
            ['notes.cfgx', 1, 'stripe-access-token', 'gitleaks-rules', ''],
            ['server.p12', 0, 'pkcs12-file', 'gitleaks-rules', ''],
        ]);
        assert.strictEqual(res.stats.leakRules.rules, 222);
        assert.ok(res.hardcodedSecrets.every((f) => f.engine !== 'gitleaks-rules' || !JSON.stringify(f).includes(ghp())), 'no secret leaves the leak-rule layer');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('leak-rule findings carry no secret value', () => {
    const fs1 = leakRules.scanText(`a = ${ghp()}\n`, 'x.txt');
    assert.strictEqual(fs1.length, 1);
    assert.ok(!JSON.stringify(fs1).includes(ghp()));
});

test('.gitleaksignore is read as gitleaks reads it, and every skip is reported', async () => {
    const { loadGitleaksIgnore, applyGitleaksIgnore } = require('../packages/core/src/leak_rules/gitleaksignore.cjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-gli-'));
    try {
        fs.mkdirSync(path.join(dir, 'sub'));
        fs.writeFileSync(path.join(dir, 'a.sh'), `# ${ghp()}\n`);
        fs.writeFileSync(path.join(dir, 'sub', 'b.sh'), `x\n# ${ghp()}\n`);
        fs.writeFileSync(path.join(dir, 'c.sh'), `# ${ghp()}\n`);
        fs.writeFileSync(path.join(dir, '.gitleaksignore'), [
            '# fixtures', '', 'a.sh:github-pat:1', 'sub\\b.sh:github-pat:2', 'not-a-fingerprint', 'c.sh:github-pat:9',
        ].join('\n'));
        const res = await scanSource(dir, new Map(), [], 0, dir, null, {});
        assert.deepStrictEqual(res.hardcodedSecrets.map((f) => f.file), ['c.sh'], 'only the unlisted line is reported');
        assert.deepStrictEqual(res.stats.gitleaksIgnore.ignored.map((x) => x.file).sort(), ['a.sh', 'sub/b.sh']);
        assert.strictEqual(res.stats.gitleaksIgnore.invalid, 1);
        const all = await scanSource(dir, new Map(), [], 0, dir, null, { useGitleaksIgnore: false });
        assert.strictEqual(all.hardcodedSecrets.length, 3, 'opting out reports everything');
        // commit fingerprints need the full SHA, as in gitleaks
        const ig = { entries: new Set(['abc123:x.js:github-pat:4']) };
        const f = [{ file: 'x.js', line: 4, type: 'github-pat', engine: 'gitleaks-rules', commit: 'abc123', commitSha: 'abc123' },
            { file: 'x.js', line: 4, type: 'github-pat', engine: 'gitleaks-rules', commit: 'abc124', commitSha: 'abc124' }];
        assert.deepStrictEqual(applyGitleaksIgnore(f, ig).kept.map((x) => x.commit), ['abc124']);
        // a symlinked ignore file is not read
        fs.unlinkSync(path.join(dir, '.gitleaksignore'));
        fs.writeFileSync(path.join(dir, 'real-ignore'), 'a.sh:github-pat:1\n');
        fs.symlinkSync(path.join(dir, 'real-ignore'), path.join(dir, '.gitleaksignore'));
        assert.strictEqual(loadGitleaksIgnore(dir).file, null);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
