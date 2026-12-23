// A report never carries a secret's full value (terminal, JSON or HTML).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { getTrace, maskValue } = require('../packages/core/src/tracer.cjs');

// Built in pieces so this file holds no key-shaped literal.
const KEY = 'AKIA' + 'QZ7RTW' + 'X4LMNB' + 'C2DP';

test('maskValue keeps only the first and last four characters', () => {
    assert.strictEqual(maskValue(KEY), 'AKIA…C2DP');
    assert.strictEqual(maskValue('short'), '****');
    assert.strictEqual(maskValue(undefined), '****');
});

test('a Literal trace masks the value in its description and context', () => {
    const t = getTrace({ type: 'Literal', value: KEY, loc: { start: { line: 1, column: 12 } } },
        `const key = "${KEY}";`);
    assert.ok(!t.description.includes(KEY));
    assert.ok(!t.context.includes(KEY));
    assert.match(t.description, /AKIA…C2DP/);
    assert.match(t.context, /const key = "AKIA…C2DP";/);
});

test('non-literal traces are unchanged', () => {
    const t = getTrace({ type: 'MemberExpression', object: { name: 'process' }, property: { name: 'env' } }, 'process.env.HOME');
    assert.strictEqual(t.context, 'process.env.HOME');
});

test('terminal, JSON and HTML reports contain no full secret', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-redact-'));
    fs.writeFileSync(path.join(dir, 'agent.js'), `const key = "${KEY}";\n`);
    const bin = path.join(__dirname, '..', 'bin', 'xoras-sentry.cjs');
    const run = (...flags) => {
        try { return execFileSync(process.execPath, [bin, dir, ...flags], { cwd: dir, encoding: 'utf8' }); }
        catch (e) { return String(e.stdout || '') + String(e.stderr || ''); }
    };
    const terminal = run();
    const json = run('--json');
    run('--html');
    const html = fs.readdirSync(dir).filter(f => f.endsWith('.html'))
        .map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    assert.match(terminal, /agent\.js:1/, 'the finding is still reported');
    for (const [name, text] of [['terminal', terminal], ['json', json], ['html', html]]) {
        assert.ok(!text.includes(KEY), `${name} report leaks the full secret`);
    }
    assert.ok(html.length > 0, 'an HTML report was written');
});
