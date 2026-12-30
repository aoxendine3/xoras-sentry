'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scanText } = require('../packages/core/src/leak_rules/index.cjs');

test('one huge unbroken line neither stops the scan nor hides a key after it', () => {
    const key = ['ghp', 'x7Kq2Lm9Rt4Wv8Zp1Nb6Hs3Yd5Fg0Jc2Qe7A'.slice(0, 36)].join('_');
    const raw = Buffer.from(`${'ab12'.repeat(3750000)}\nconst t = "${key}";\n`);
    const hits = scanText(raw, 'blob.js');
    assert.ok(hits.some((h) => h.type === 'github-pat' && h.line === 2), JSON.stringify(hits.map((h) => [h.type, h.line])));
});
