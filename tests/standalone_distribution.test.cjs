'use strict';
/**
 * TDD & Adversarial Regression Suite for XORAS Sentry Standalone Cross-Platform Distribution,
 * Discoverability Tags, README, Technical Spec, Landing Pages, and Vance Audit Remediations.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function sha256File(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeFakeStripeKey() {
    return 'sk_live_' + 'AbCdEfGhJkMnPqRsTuVwXyZ23456789a';
}

test('package.json and subpackages define comprehensive discoverability tags and scripts', () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(Array.isArray(rootPkg.keywords), 'root package.json must define keywords array');
    assert.ok(rootPkg.keywords.length >= 15, `expected >= 15 keywords, got ${rootPkg.keywords.length}`);
    for (const required of ['xoras-sentry', 'secret-scanner', 'ast-security', 'local-first', 'zero-dependency', 'standalone-app', 'supply-chain-security']) {
        assert.ok(rootPkg.keywords.includes(required), `missing required keyword: ${required}`);
    }
    assert.ok(rootPkg.homepage && rootPkg.homepage.startsWith('https://'), 'homepage must be set');
    assert.ok(rootPkg.bugs && rootPkg.bugs.url && rootPkg.bugs.url.startsWith('https://'), 'bugs.url must be set');
    assert.ok(rootPkg.engines && rootPkg.engines.node, 'engines.node must be set');
    assert.ok(rootPkg.scripts['build:standalone'], 'build:standalone script must exist');
    assert.ok(rootPkg.scripts['test:standalone'], 'test:standalone script must exist');

    const topicsPath = path.join(ROOT, 'packaging', 'github-topics.json');
    assert.ok(fs.existsSync(topicsPath), 'packaging/github-topics.json must exist');
    const topicsDoc = JSON.parse(fs.readFileSync(topicsPath, 'utf8'));
    assert.ok(Array.isArray(topicsDoc.names), 'github-topics.json must have names array');
    assert.ok(topicsDoc.names.length >= 10 && topicsDoc.names.length <= 20, 'GitHub topics must be between 10 and 20');
    for (const t of topicsDoc.names) {
        assert.match(t, /^[a-z0-9][a-z0-9-]{0,49}$/, `invalid GitHub topic format: ${t}`);
    }
    assert.strictEqual(new Set(topicsDoc.names).size, topicsDoc.names.length, 'topics must be unique');

    const applyScript = path.join(ROOT, 'scripts', 'apply-github-topics.sh');
    assert.ok(fs.existsSync(applyScript), 'scripts/apply-github-topics.sh must exist');
    const bashCheck = spawnSync('/bin/bash', ['-n', applyScript], { encoding: 'utf8' });
    assert.strictEqual(bashCheck.status, 0, `apply-github-topics.sh syntax error: ${bashCheck.stderr}`);
});

test('cross-platform helper blocks all adversarial URLs, shell metacharacters, userinfo, and non-canonical IPs', () => {
    const platform = require(path.join(ROOT, 'packaging', 'app', 'platform.cjs'));
    assert.strictEqual(platform.isSafeOpenUrl('http://127.0.0.1:41234/?t=abc123'), true);
    assert.strictEqual(platform.isSafeOpenUrl('https://github.com/aoxendine3/xoras-sentry'), true);

    const malicious = [
        'http://127.0.0.1:41234/?t=abc&calc=1',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'https://example.com/$(whoami)',
        'https://example.com/%COMSPEC%',
        'https://example.com/a^b',
        'https://example.com/!PATH!',
        'https://example.com/(calc)',
        'https://example.com/%0d%0aSet-Cookie:x',
        'https://example.com/\u0007bell',
        'http://evil:pass@127.0.0.1:8080/',
        'http://2130706433:8080/',
        'http://0x7f000001:8080/',
        'http://127.1:8080/',
        'http://0177.0.0.1:8080/',
        'http://127.0.0.1@evil.com/',
        'http://127.0.0.1.evil.com/',
        'http://[::1]:8080/',
    ];
    for (const bad of malicious) {
        assert.strictEqual(platform.isSafeOpenUrl(bad), false, `must reject unsafe URL: ${bad}`);
    }

    const macDir = platform.appDataDir('/Users/test', 'darwin', {});
    assert.strictEqual(macDir, path.join('/Users/test', 'Library', 'Application Support', 'Xoras Sentry'));

    const winDir = platform.appDataDir('C:\\Users\\test', 'win32', { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' });
    assert.ok(winDir.endsWith('Xoras Sentry'));

    const linDir = platform.appDataDir('/home/test', 'linux', { XDG_DATA_HOME: '/home/test/.xdg' });
    assert.strictEqual(linDir, path.join('/home/test/.xdg', 'xoras-sentry'));

    assert.strictEqual(platform.platformLabel('darwin'), 'macOS');
    assert.strictEqual(platform.platformLabel('win32'), 'Windows');
    assert.strictEqual(platform.platformLabel('linux'), 'Linux');
});

test('server allowedPath blocks parent traversal and leaf symlinks escaping home', () => {
    const { allowedPath } = require(path.join(ROOT, 'packaging', 'app', 'server.cjs'));
    const fakeHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-reveal-guard-')));
    try {
        const inside = path.join(fakeHome, 'note.txt');
        fs.writeFileSync(inside, 'ok\n');
        const linkOut = path.join(fakeHome, 'escape-link');
        fs.symlinkSync('/etc/hosts', linkOut);

        assert.strictEqual(allowedPath(inside, fakeHome), inside);
        assert.strictEqual(allowedPath(path.join(fakeHome, '..'), fakeHome), null, 'must block <home>/..');
        assert.strictEqual(allowedPath(fakeHome + '/..', fakeHome), null, 'must block trailing /..');
        assert.strictEqual(allowedPath(linkOut, fakeHome), null, 'must block leaf symlink outside home');
        assert.strictEqual(allowedPath('/etc/hosts', fakeHome), null, 'must block absolute path outside home');
    } finally {
        fs.rmSync(fakeHome, { recursive: true, force: true });
    }
});

test('main.cjs --app --open does not prematurely exit when stdin is /dev/null (detached .desktop launch)', async () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'packaging', 'app', 'main.cjs'), '--app', '--open'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, XORAS_SENTRY_NO_OPEN: '1' },
    });
    // Wait until URL prints, then confirm process remains alive past 700 ms (previously exited at ~350 ms)
    let printedUrl = false;
    let exitedEarly = false;
    child.stdout.on('data', (d) => {
        if (String(d).includes('XORAS_SENTRY_URL http://127.0.0.1:')) printedUrl = true;
    });
    child.on('exit', () => { exitedEarly = true; });
    try {
        await new Promise((r) => setTimeout(r, 850));
        assert.strictEqual(printedUrl, true, 'main.cjs --app --open must emit XORAS_SENTRY_URL');
        assert.strictEqual(exitedEarly, false, 'main.cjs --app --open must stay alive when stdin is /dev/null');
    } finally {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
    }
});

test('build-standalone.cjs builds verified cross-platform MIT bundles resilient to edge-case paths, symlinks, and re-installs', () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-standalone-test-'));
    try {
        const res = spawnSync(process.execPath, [path.join(ROOT, 'packaging', 'build-standalone.cjs')], {
            cwd: ROOT,
            env: { ...process.env, STANDALONE_OUT: outDir, SKIP_MAC_BUILD: '1' },
            encoding: 'utf8',
            timeout: 120000,
        });
        assert.strictEqual(res.status, 0, `build-standalone.cjs failed:\n${res.stdout}\n${res.stderr}`);

        const manifestPath = path.join(outDir, 'MANIFEST.json');
        const sumsPath = path.join(outDir, 'SHA256SUMS');
        const guidePath = path.join(outDir, 'INSTALL-STANDALONE.md');
        assert.ok(fs.existsSync(manifestPath), 'MANIFEST.json missing');
        assert.ok(fs.existsSync(sumsPath), 'SHA256SUMS missing');
        assert.ok(fs.existsSync(guidePath), 'INSTALL-STANDALONE.md missing');

        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        assert.strictEqual(manifest.product, 'Xoras Sentry Standalone');
        assert.strictEqual(manifest.license, 'MIT');
        assert.ok(Array.isArray(manifest.tags) && manifest.tags.length >= 15);
        assert.ok(Array.isArray(manifest.artifacts) && manifest.artifacts.length >= 2);
        for (const a of manifest.artifacts) {
            assert.ok(!a.file.includes('-test.vsix'), `must not ship -test.vsix: ${a.file}`);
        }

        // Verify SHA256SUMS byte-for-byte against real files
        const sumLines = fs.readFileSync(sumsPath, 'utf8').trim().split('\n').filter(Boolean);
        assert.ok(sumLines.length >= 3, 'SHA256SUMS must cover all release files');
        for (const line of sumLines) {
            const m = line.match(/^([0-9a-f]{64})  (.+)$/);
            assert.ok(m, `malformed SHA256SUMS line: ${line}`);
            const fpath = path.join(outDir, m[2]);
            assert.ok(fs.existsSync(fpath), `file listed in SHA256SUMS missing: ${m[2]}`);
            assert.strictEqual(sha256File(fpath), m[1], `SHA-256 mismatch for ${m[2]}`);
        }

        const winZip = fs.readdirSync(outDir).find((f) => f.endsWith('-windows.zip'));
        const linTgz = fs.readdirSync(outDir).find((f) => f.endsWith('-linux.tar.gz'));
        assert.ok(winZip, 'Windows .zip artifact missing');
        assert.ok(linTgz, 'Linux .tar.gz artifact missing');

        // Inspect Windows zip contents and script hardening
        const winList = execFileSync('/usr/bin/unzip', ['-Z1', path.join(outDir, winZip)], { encoding: 'utf8' });
        assert.ok(!/(^|\/)team\//.test(winList), 'PROPRIETARY LEAK: team/ found inside MIT Windows standalone zip!');
        for (const reqFile of ['Launch-Xoras-Sentry.bat', 'Scan-Folder-Drop.bat', 'Install-Xoras-Sentry.ps1', 'Uninstall-Xoras-Sentry.ps1', 'README-WINDOWS.txt', 'packaging/app/drop_scan.cjs', 'LICENSE', 'NOTICE']) {
            assert.ok(winList.includes(reqFile), `Windows zip missing ${reqFile}`);
        }

        const winUnpack = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-win-unpack-'));
        try {
            execFileSync('/usr/bin/unzip', ['-q', path.join(outDir, winZip), '-d', winUnpack]);
            const winTop = path.join(winUnpack, fs.readdirSync(winUnpack)[0]);
            const launchBat = fs.readFileSync(path.join(winTop, 'Launch-Xoras-Sentry.bat'), 'utf8');
            const dropBat = fs.readFileSync(path.join(winTop, 'Scan-Folder-Drop.bat'), 'utf8');
            const installPs1 = fs.readFileSync(path.join(winTop, 'Install-Xoras-Sentry.ps1'), 'utf8');
            const uninstallPs1 = fs.readFileSync(path.join(winTop, 'Uninstall-Xoras-Sentry.ps1'), 'utf8');

            assert.ok(!/enabledelayedexpansion/i.test(launchBat), 'Launch-Xoras-Sentry.bat must not enable delayed expansion');
            assert.ok(!/enabledelayedexpansion/i.test(dropBat), 'Scan-Folder-Drop.bat must not enable delayed expansion');
            assert.ok(!/if "%TARGET%"==""/i.test(dropBat), 'Scan-Folder-Drop.bat must not use unsafe if "%TARGET%"==""');
            assert.ok(installPs1.includes('ReparsePoint'), 'Install-Xoras-Sentry.ps1 must check ReparsePoint');
            assert.ok(installPs1.includes('$SameDir'), 'Install-Xoras-Sentry.ps1 must guard against in-place self-wipe');
            assert.ok(uninstallPs1.includes('ReparsePoint'), 'Uninstall-Xoras-Sentry.ps1 must check ReparsePoint');

            // Test drop_scan.cjs directly on a clean folder (including quoted path simulation)
            const dropFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-drop-fix-'));
            try {
                fs.writeFileSync(path.join(dropFixture, 'ok.js'), 'const a = 1;\n');
                const okDrop = spawnSync(process.execPath, [path.join(winTop, 'packaging', 'app', 'drop_scan.cjs'), `"${dropFixture}"`], { encoding: 'utf8' });
                assert.strictEqual(okDrop.status, 0, `drop_scan.cjs failed on clean quoted folder:\n${okDrop.stdout}\n${okDrop.stderr}`);
            } finally {
                fs.rmSync(dropFixture, { recursive: true, force: true });
            }
        } finally {
            fs.rmSync(winUnpack, { recursive: true, force: true });
        }

        // Inspect Linux tar.gz contents (zero proprietary team/ files, required scripts present)
        const linList = execFileSync('/usr/bin/tar', ['-tzf', path.join(outDir, linTgz)], { encoding: 'utf8' });
        assert.ok(!/(^|\/)team\//.test(linList), 'PROPRIETARY LEAK: team/ found inside MIT Linux standalone tar.gz!');
        for (const reqFile of ['launch.sh', 'scan-drop.sh', 'install-linux.sh', 'uninstall-linux.sh', 'xoras-sentry.desktop', 'README-LINUX.txt', 'LICENSE', 'NOTICE']) {
            assert.ok(linList.includes(reqFile), `Linux tar.gz missing ${reqFile}`);
        }

        // Unpack Linux bundle and run full adversarial edge-case suite
        const unpackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-linux-unpack-'));
        const scanFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-fixture-'));
        try {
            execFileSync('/usr/bin/tar', ['-xzf', path.join(outDir, linTgz), '-C', unpackDir]);
            const topDir = path.join(unpackDir, fs.readdirSync(unpackDir)[0]);

            for (const sh of ['launch.sh', 'scan-drop.sh', 'install-linux.sh', 'uninstall-linux.sh']) {
                const syntax = spawnSync('/bin/bash', ['-n', path.join(topDir, sh)], { encoding: 'utf8' });
                assert.strictEqual(syntax.status, 0, `${sh} syntax error: ${syntax.stderr}`);
            }

            // Clean vs leak scan via scan-drop.sh
            fs.writeFileSync(path.join(scanFixture, 'clean.js'), 'export const answer = 42;\n');
            const cleanRun = spawnSync('/bin/bash', [path.join(topDir, 'scan-drop.sh'), scanFixture], { encoding: 'utf8' });
            assert.strictEqual(cleanRun.status, 0, `clean scan should exit 0:\n${cleanRun.stdout}\n${cleanRun.stderr}`);

            fs.writeFileSync(path.join(scanFixture, 'leak.js'), `const stripeKey = "${makeFakeStripeKey()}";\n`);
            const leakRun = spawnSync('/bin/bash', [path.join(topDir, 'scan-drop.sh'), scanFixture], { encoding: 'utf8' });
            assert.strictEqual(leakRun.status, 1, `leak scan should fail closed (exit 1):\n${leakRun.stdout}\n${leakRun.stderr}`);

            // Test install-linux.sh against adversarial HOME names: pipe '|', ampersand '&', and spaces
            const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-adv-homes-'));
            try {
                for (const label of ['home|pipe', 'home&amp', 'home with spaces']) {
                    const h = path.join(baseTmp, label);
                    fs.mkdirSync(h, { recursive: true });
                    const inst = spawnSync('/bin/bash', [path.join(topDir, 'install-linux.sh')], {
                        cwd: topDir,
                        env: { ...process.env, HOME: h, XDG_DATA_HOME: path.join(h, '.local', 'share') },
                        encoding: 'utf8',
                    });
                    assert.strictEqual(inst.status, 0, `install-linux.sh failed for ${label}:\n${inst.stdout}\n${inst.stderr}`);
                    const desktopPath = path.join(h, '.local', 'share', 'applications', 'xoras-sentry.desktop');
                    const desktopTxt = fs.readFileSync(desktopPath, 'utf8');
                    const expectedAppDir = path.join(h, '.local', 'share', 'xoras-sentry');
                    assert.ok(desktopTxt.includes(`Exec="${expectedAppDir}/launch.sh" %F`), `XDG Exec corrupted for ${label}:\n${desktopTxt}`);

                    // In-place re-install must NOT wipe APP_DIR!
                    const reinst = spawnSync('/bin/bash', [path.join(expectedAppDir, 'install-linux.sh')], {
                        cwd: expectedAppDir,
                        env: { ...process.env, HOME: h, XDG_DATA_HOME: path.join(h, '.local', 'share') },
                        encoding: 'utf8',
                    });
                    assert.strictEqual(reinst.status, 0, `in-place reinstall failed for ${label}:\n${reinst.stderr}`);
                    assert.ok(fs.existsSync(path.join(expectedAppDir, 'bin', 'xoras-sentry.cjs')), `in-place reinstall wiped files for ${label}`);

                    // Run installed CLI & uninstall cleanly
                    const installedBin = path.join(h, '.local', 'bin', 'xoras-sentry');
                    const verCheck = spawnSync(installedBin, ['--version'], { encoding: 'utf8' });
                    assert.strictEqual(verCheck.status, 0, `installed CLI failed for ${label}`);
                    assert.match(verCheck.stdout, /2\.1\.\d+/);

                    const uninst = spawnSync('/bin/bash', [path.join(expectedAppDir, 'uninstall-linux.sh')], {
                        env: { ...process.env, HOME: h, XDG_DATA_HOME: path.join(h, '.local', 'share') },
                        encoding: 'utf8',
                    });
                    assert.strictEqual(uninst.status, 0, `uninstall failed for ${label}`);
                    assert.ok(!fs.existsSync(installedBin), `CLI symlink still present after uninstall for ${label}`);
                    assert.ok(!fs.existsSync(desktopPath), `.desktop still present after uninstall for ${label}`);
                }
            } finally {
                fs.rmSync(baseTmp, { recursive: true, force: true });
            }
        } finally {
            fs.rmSync(unpackDir, { recursive: true, force: true });
            fs.rmSync(scanFixture, { recursive: true, force: true });
        }
    } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
    }
});

test('README, TECHNICAL_SPEC, and both landing pages are aligned, tag-rich, and free of stale v1.2/forex artifacts', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const techSpec = fs.readFileSync(path.join(ROOT, 'docs', 'TECHNICAL_SPEC.md'), 'utf8');
    const docsHtml = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
    const rootHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

    for (const term of ['Standalone', 'macOS', 'Windows', 'Linux', 'VS Code', 'Homebrew', 'GitHub Action', 'Xoras Sentry Team', '222', 'SHA256SUMS', 'Scan-Folder-Drop.bat', 'install-linux.sh', 'Install-Xoras-Sentry.ps1']) {
        assert.ok(readme.includes(term), `README.md missing required section/term: ${term}`);
    }
    assert.ok(!readme.includes('-test.vsix'), 'README.md must not reference -test.vsix');

    assert.match(techSpec, /v2\.1\.\d+/, 'docs/TECHNICAL_SPEC.md must be updated to v2.1.x');
    assert.ok(!techSpec.includes('[v1.2]'), 'docs/TECHNICAL_SPEC.md still has stale [v1.2] header');
    for (const term of ['222', '127.0.0.1', 'O_NOFOLLOW', 'SF_DATALESS', 'NIST SSDF']) {
        assert.ok(techSpec.includes(term), `docs/TECHNICAL_SPEC.md missing spec item: ${term}`);
    }

    for (const [label, html] of [['docs/index.html', docsHtml], ['index.html', rootHtml]]) {
        assert.ok(!/EUR\/USD|mt4-nexus|V1\.2\.2|BSL-1\.1|-test\.vsix/i.test(html), `${label} contains stale v1.2/MT4/BSL/-test.vsix artifacts`);
        assert.ok(html.includes('Content-Security-Policy'), `${label} missing CSP meta tag`);
        assert.ok(html.includes('name="keywords"'), `${label} missing meta keywords tags`);
        assert.ok(html.includes('application/ld+json'), `${label} missing JSON-LD SoftwareApplication metadata`);
        for (const term of ['Standalone', 'Windows', 'macOS', 'Linux', 'VS Code', 'Homebrew', 'GitHub Action', 'Xoras Sentry Team', '222', 'Scan-Folder-Drop.bat', 'install-linux.sh']) {
            assert.ok(html.includes(term), `${label} missing required content: ${term}`);
        }
    }

    assert.ok(docsHtml.includes('assets/xoras-sentry-v2-banner.jpg'), 'docs/index.html must reference assets/xoras-sentry-v2-banner.jpg');
    assert.ok(rootHtml.includes('docs/assets/xoras-sentry-v2-banner.jpg'), 'index.html must reference docs/assets/xoras-sentry-v2-banner.jpg');
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'assets', 'xoras-sentry-v2-banner.jpg')), 'banner image file must exist on disk');
});
