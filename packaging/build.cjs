#!/usr/bin/env node
'use strict';
/**
 * Builds the packaged Xoras Sentry into dist/:
 *   xoras-sentry            one file, runs without Node installed (Apple silicon)
 *   Xoras Sentry.app        the Mac app: setup screens, scans, results
 *   Xoras-Sentry-<v>.dmg    the app ready to drag into Applications
 *   SHA256SUMS              checksums of the three
 * Local only: nothing is uploaded, published or notarized here.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
// BUILD_OUT puts the build somewhere else, for example while a copy in dist/ is open and in use.
const DIST = process.env.BUILD_OUT ? path.resolve(process.env.BUILD_OUT) : path.join(ROOT, 'dist');
// Build outside iCloud-synced folders: iCloud tags files with Finder data that code signing refuses.
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-build-'));
const { VERSION: CODE_VERSION } = require('../bin/xoras-sentry.cjs');
// Until a release is made on purpose (RELEASE=1), builds are labelled as test builds,
// so a build of unreleased code can never pass for the published version.
const VERSION = process.env.RELEASE === '1' ? CODE_VERSION : `${CODE_VERSION}-test`;
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
const step = (m) => console.log(`\n» ${m}`);

if (process.platform !== 'darwin') { console.error('The Mac app builds on macOS only.'); process.exit(1); }
fs.mkdirSync(DIST, { recursive: true });

step('Building the editor extension');
// The app installs this exact file when the user picks the editor option; its hash travels with it.
const vsixBuild = require('./vscode/build.cjs');
process.env.VSIX_OUT = DIST;
const ext = vsixBuild.build();
const extMeta = path.join(WORK, 'vscode.json');
fs.writeFileSync(extMeta, JSON.stringify({ id: ext.id, version: ext.version, sha256: ext.sha256 }));
console.log(`  ${path.basename(ext.vsix)} (${ext.sha256.slice(0, 12)}…)`);

step('Bundling Sentry into one script');
const bundle = path.join(WORK, 'sentry.bundle.cjs');
sh(path.join(ROOT, 'node_modules/.bin/esbuild'), [path.join(__dirname, 'app/main.cjs'), '--bundle', '--platform=node', '--target=node22', '--format=cjs',
    '--loader:.html=text', '--external:acorn', '--external:acorn-walk', '--external:../build/Release/enclave_bridge.node',
    '--legal-comments=inline', `--outfile=${bundle}`, '--log-level=warning']);

step('Finding a Node that can build single executables');
function seaNode() {
    for (const n of [process.env.SEA_NODE, process.execPath, '/usr/local/bin/node', '/opt/homebrew/bin/node'].filter(Boolean)) {
        try {
            const ok = sh(n, ['-p', 'process.config.variables.single_executable_application']).trim() === 'true';
            if (ok) return n;
        } catch (_e) { /* try the next */ }
    }
    throw new Error('No Node with single-executable support found. Install the official Node from nodejs.org, or set SEA_NODE.');
}
let node = seaNode();
const arch = os.arch() === 'arm64' ? 'arm64' : 'x86_64';
if (/universal/.test(sh('/usr/bin/file', [node]))) {
    // A universal Node carries the SEA marker once per architecture; build from this Mac's half.
    const thin = path.join(WORK, `node-${arch}`);
    sh('/usr/bin/lipo', [node, '-thin', arch, '-output', thin]);
    sh('/usr/bin/codesign', ['--sign', '-', '--force', thin]);
    node = thin;
}
console.log(`  ${node} (${sh(node, ['-v']).trim()}, ${arch})`);

step('Building the single executable');
const exe = path.join(WORK, 'xoras-sentry');
const seaCfg = path.join(WORK, 'sea.json');
// Sealed into the executable: the Command Center pages (served by the app itself) and the editor extension.
const { UI_FILES } = require('./app/command_center.cjs');
const assets = { 'vscode.vsix': ext.vsix, 'vscode.json': extMeta, 'parity/README.md': path.join(ROOT, 'tools', 'leak_rules_parity', 'README.md') };
for (const rel of UI_FILES) assets[`cc/${rel}`] = path.join(ROOT, 'lab', 'ui', rel);
fs.writeFileSync(seaCfg, JSON.stringify({ main: bundle, output: exe, disableExperimentalSEAWarning: true, useCodeCache: false, assets }));
sh(node, ['--build-sea', seaCfg], { cwd: WORK });
sh('/usr/bin/codesign', ['--sign', '-', '--force', '--identifier', 'tech.xoras.sentry.cli', exe]);
const v = sh(exe, ['--help']).match(/v?(\d+\.\d+\.\d+)/);
console.log(`  xoras-sentry (${(fs.statSync(exe).size / 1e6).toFixed(0)} MB, reports ${v ? v[1] : '?'})`);

step('Building the Mac app');
const app = path.join(WORK, 'Xoras Sentry.app');
const macos = path.join(app, 'Contents', 'MacOS');
const res = path.join(app, 'Contents', 'Resources');
fs.mkdirSync(macos, { recursive: true });
fs.mkdirSync(res, { recursive: true });
sh('/usr/bin/xcrun', ['swiftc', '-O', '-o', path.join(macos, 'Xoras Sentry'), path.join(__dirname, 'mac/SentryApp.swift'), '-framework', 'Cocoa', '-framework', 'WebKit']);
fs.copyFileSync(exe, path.join(res, 'xoras-sentry'));
fs.chmodSync(path.join(res, 'xoras-sentry'), 0o755);
const iconset = path.join(WORK, 'AppIcon.iconset');
sh('/usr/bin/xcrun', ['swift', path.join(__dirname, 'mac/icon.swift'), iconset]);
sh('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(res, 'AppIcon.icns')]);
fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Xoras Sentry</string>
  <key>CFBundleDisplayName</key><string>Xoras Sentry</string>
  <key>CFBundleIdentifier</key><string>tech.xoras.sentry</string>
  <key>CFBundleExecutable</key><string>Xoras Sentry</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>MIT licence. Includes gitleaks rules (MIT).</string>
</dict></plist>
`);
sh('/usr/bin/xattr', ['-cr', app]);
sh('/usr/bin/codesign', ['--sign', '-', '--force', '--identifier', 'tech.xoras.sentry.cli', path.join(res, 'xoras-sentry')]);
sh('/usr/bin/codesign', ['--sign', '-', '--force', app]);
sh('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
console.log('  Xoras Sentry.app (signed and verified)');

step('Making the disk image');
const dmgDir = path.join(WORK, 'dmg');
fs.mkdirSync(dmgDir);
sh('/usr/bin/ditto', [app, path.join(dmgDir, 'Xoras Sentry.app')]);
fs.symlinkSync('/Applications', path.join(dmgDir, 'Applications'));
const dmg = path.join(DIST, `Xoras-Sentry-${VERSION}.dmg`);
fs.rmSync(dmg, { force: true });
sh('/usr/bin/hdiutil', ['create', '-volname', 'Xoras Sentry', '-srcfolder', dmgDir, '-ov', '-format', 'UDZO', '-quiet', dmg]);
console.log(`  ${dmg} (${(fs.statSync(dmg).size / 1e6).toFixed(0)} MB)`);

step('Checksums');
const sum = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// Copy the finished, signed pieces out of the work folder.
const outExe = path.join(DIST, 'xoras-sentry');
const outApp = path.join(DIST, 'Xoras Sentry.app');
fs.rmSync(outExe, { force: true });
fs.rmSync(outApp, { recursive: true, force: true });
sh('/usr/bin/ditto', ['--norsrc', '--noextattr', exe, outExe]);
sh('/usr/bin/ditto', ['--norsrc', '--noextattr', app, outApp]);
const lines = [outExe, path.join(outApp, 'Contents/MacOS/Xoras Sentry'), dmg].map((f) => `${sum(f)}  ${path.relative(DIST, f)}`);
fs.writeFileSync(path.join(DIST, 'SHA256SUMS'), lines.join('\n') + '\n');
console.log(lines.map((l) => `  ${l}`).join('\n'));
fs.rmSync(WORK, { recursive: true, force: true });
console.log('\nDone. Signed for this Mac only (ad hoc); other Macs need a Developer ID signature and notarization.');
