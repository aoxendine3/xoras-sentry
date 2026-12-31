'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { edgePath, openWindow } = require('../packaging/app/platform.cjs');

test('finds Edge where Windows keeps it, and says so when it is not there', () => {
    const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files' };
    const at = path.win32.join('C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    assert.equal(edgePath(env, (f) => f === at), at);
    assert.equal(edgePath(env, () => false), null);
    assert.equal(edgePath({}, () => true), null);
});

test('an unsafe address never reaches the window', async () => {
    let ran = 0;
    const run = () => { ran += 1; return new EventEmitter(); };
    for (const bad of ['http://evil.example/', 'file:///c:/x', 'http://127.0.0.1:80/ --load-extension=x', 'javascript:alert(1)']) {
        assert.equal(await openWindow(bad, 'win32', {}, run), false);
    }
    assert.equal(ran, 0);
});
