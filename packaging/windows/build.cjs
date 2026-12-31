#!/usr/bin/env node
'use strict';
/**
 * Builds Xoras-Sentry-Setup-<version>.exe: node packaging/windows/build.cjs <folder with node.exe and LICENSE> [out folder]
 * Needs makensis. The bundled Node must match the fingerprint below exactly, or nothing is built.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const NODE = { version: '24.24.0', sha256: '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e' };
const HERE = __dirname;
const ROOT = path.resolve(HERE, '..', '..');

function build(nodeDir, outDir) {
    const { stageMitStandalone } = require('../build-standalone.cjs');
    const { VERSION } = require(path.join(ROOT, 'bin', 'xoras-sentry.cjs'));
    const exe = fs.readFileSync(path.join(nodeDir, 'node.exe'));
    const got = crypto.createHash('sha256').update(exe).digest('hex');
    if (got !== NODE.sha256) throw new Error(`node.exe is not the Node ${NODE.version} we checked (${got}). Nothing was built.`);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-setup-'));
    try {
        const stage = path.join(work, 'stage');
        fs.mkdirSync(stage);
        stageMitStandalone(stage);
        fs.writeFileSync(path.join(stage, 'node.exe'), exe);
        fs.copyFileSync(path.join(nodeDir, 'LICENSE'), path.join(stage, 'NODE-LICENSE.txt'));
        const icon = path.join(HERE, 'icon.ico');
        fs.mkdirSync(outDir, { recursive: true });
        const setup = path.join(path.resolve(outDir), `Xoras-Sentry-Setup-${VERSION}.exe`);
        const nsis = (script, defs) => execFileSync(process.env.MAKENSIS || 'makensis', ['-V2', '-WX', '-INPUTCHARSET', 'UTF8', ...Object.entries(defs).map(([k, v]) => `-D${k}=${v}`), path.join(HERE, script)], { stdio: 'inherit' });
        nsis('launcher.nsi', { OUT: path.join(stage, 'Xoras Sentry.exe'), ICON: icon, VER: VERSION });
        nsis('installer.nsi', { OUT: setup, ICON: icon, VER: VERSION, STAGE: stage, ART: HERE });
        const sha = crypto.createHash('sha256').update(fs.readFileSync(setup)).digest('hex');
        fs.writeFileSync(`${setup}.sha256`, `${sha}  ${path.basename(setup)}\n`);
        console.log(`BUILT ${setup} ${fs.statSync(setup).size} ${sha}`);
        return setup;
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

if (require.main === module) build(process.argv[2], process.argv[3] || path.join(ROOT, 'dist', 'windows'));
module.exports = { build, NODE };
