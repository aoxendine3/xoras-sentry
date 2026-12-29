'use strict';
/**
 * Cross-platform helpers for Xoras Sentry Standalone (macOS, Windows, Linux).
 * Zero external dependencies. Fail-closed on unsafe URLs, non-canonical IPs,
 * userinfo, control characters, or shell metacharacters.
 */
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const LITERAL_LOOPBACK_RE = /^http:\/\/127\.0\.0\.1(?::(\d{1,5}))?(?:\/|\?|$)/;

/**
 * Strict URL allowlist validator.
 * Permits only:
 *   - https://<host>... (without userinfo)
 *   - http://127.0.0.1[:<port>]/... (literal canonical IPv4 loopback only — rejects
 *     decimal 2130706433, hex 0x7f000001, shorthand 127.1, octal 0177.0.0.1)
 * Rejects control chars (\x00-\x1f, \x7f), whitespace, quotes, Windows cmd/shell
 * metacharacters (& | ; $ < > \ ^ % ! ( ) `), encoded CRLF (%0d / %0a), and userinfo.
 */
function parseSafeOpenUrl(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
    if (/[\x00-\x1f\x7f\s"'`&|;$<>\\^%!()]/.test(raw)) return null;
    if (/%0[ad]/i.test(raw)) return null;
    let parsed;
    try {
        parsed = new URL(raw);
    } catch (_e) {
        return null;
    }
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === 'https:') {
        return parsed.href;
    }
    if (parsed.protocol === 'http:') {
        const m = raw.match(LITERAL_LOOPBACK_RE);
        if (!m || parsed.hostname !== '127.0.0.1') return null;
        if (m[1]) {
            const portNum = Number(m[1]);
            if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
        }
        return parsed.href;
    }
    return null;
}

function isSafeOpenUrl(raw) {
    return parseSafeOpenUrl(raw) !== null;
}

function platformLabel(plat = process.platform) {
    if (plat === 'darwin') return 'macOS';
    if (plat === 'win32') return 'Windows';
    if (plat === 'linux') return 'Linux';
    return plat;
}

function appDataDir(home = os.homedir(), plat = process.platform, env = process.env) {
    if (plat === 'darwin') {
        return path.join(home, 'Library', 'Application Support', 'Xoras Sentry');
    }
    if (plat === 'win32') {
        const base = (env && env.LOCALAPPDATA) || path.join(home, 'AppData', 'Local');
        return path.join(base, 'Xoras Sentry');
    }
    const xdg = (env && env.XDG_DATA_HOME) || path.join(home, '.local', 'share');
    return path.join(xdg, 'xoras-sentry');
}

function openBrowser(url, plat = process.platform) {
    const safeHref = parseSafeOpenUrl(url);
    if (!safeHref) {
        return Promise.resolve(false);
    }
    return new Promise((resolve) => {
        if (plat === 'darwin') {
            execFile('/usr/bin/open', [safeHref], () => resolve(true));
        } else if (plat === 'win32') {
            // Avoid cmd.exe /c completely; rundll32 invokes the OS URL handler directly without shell parsing.
            execFile('rundll32.exe', ['url.dll,FileProtocolHandler', safeHref], { windowsHide: true }, () => resolve(true));
        } else {
            execFile('xdg-open', [safeHref], () => resolve(true));
        }
    });
}

function revealPath(targetPath, plat = process.platform) {
    if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) {
        return Promise.resolve(false);
    }
    return new Promise((resolve) => {
        if (plat === 'darwin') {
            execFile('/usr/bin/open', ['-R', targetPath], () => resolve(true));
        } else if (plat === 'win32') {
            execFile('explorer.exe', [`/select,${targetPath}`], { windowsHide: true }, () => resolve(true));
        } else {
            execFile('xdg-open', [path.dirname(targetPath)], () => resolve(true));
        }
    });
}

function pickFolder(home, allowedDirFn, plat = process.platform) {
    return new Promise((resolve) => {
        const finish = (err, raw) => {
            if (err) {
                resolve({ path: null, reason: 'No folder chosen.' });
                return;
            }
            const trimmed = String(raw || '').trim().replace(/[\\/]+$/, '');
            const ok = trimmed ? allowedDirFn(trimmed, home) : null;
            resolve(ok ? { path: ok } : { path: null, reason: 'Choose a folder inside your home folder.' });
        };

        if (plat === 'darwin') {
            execFile('/usr/bin/osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose a folder for Xoras Sentry to scan")'], { timeout: 300000 }, finish);
        } else if (plat === 'win32') {
            const ps = [
                '-NoProfile', '-NonInteractive', '-STA', '-Command',
                'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "Choose a folder for Xoras Sentry to scan"; if ($d.ShowDialog() -eq "OK") { Write-Output $d.SelectedPath }'
            ];
            execFile('powershell.exe', ps, { timeout: 300000, windowsHide: true }, finish);
        } else {
            execFile('zenity', ['--file-selection', '--directory', '--title=Choose a folder for Xoras Sentry to scan'], { timeout: 300000 }, (err, out) => {
                if (!err) return finish(null, out);
                execFile('kdialog', ['--getexistingdirectory', home], { timeout: 300000 }, finish);
            });
        }
    });
}

function killProcessTree(child, plat = process.platform) {
    if (!child || child.exitCode !== null || child.signalCode) return;
    if (plat === 'win32') {
        try {
            execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        } catch (_e) { /* fallback */ }
        try { child.kill(); } catch (_e) { /* already gone */ }
        return;
    }
    try { process.kill(-child.pid, 'SIGTERM'); } catch (_e) { /* already gone */ }
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_e) { /* already gone */ } }, 2000).unref();
}

module.exports = {
    parseSafeOpenUrl,
    isSafeOpenUrl,
    platformLabel,
    appDataDir,
    openBrowser,
    revealPath,
    pickFolder,
    killProcessTree,
};
