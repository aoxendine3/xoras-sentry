'use strict';
/**
 * Safe cross-platform drag-and-drop / interactive folder scan runner.
 * Avoids shell/batch metacharacter expansion completely by reading folder paths
 * via Node readline (when omitted) and invoking the scanner via execFileSync.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');

const BIN = path.resolve(__dirname, '../../bin/xoras-sentry.cjs');

function normalizeInputPath(raw) {
    let s = String(raw || '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        s = s.slice(1, -1).trim();
    }
    return s;
}

function runScan(target, extraArgs) {
    const resolved = path.resolve(target);
    if (!fs.existsSync(resolved)) {
        console.error(`[FAIL-CLOSED] Target path does not exist: ${resolved}`);
        leave(2);
        return;
    }
    const res = spawnSync(process.execPath, [BIN, resolved, '--secrets-only', ...extraArgs], {
        stdio: 'inherit',
    });
    leave(res.status === null ? 1 : res.status);
}

// Opened from an icon, the window would close before anyone could read it.
function leave(code) {
    if (!pause) process.exit(code);
    console.log(`\n${code === 0 ? 'Nothing was found.' : code === 1 ? 'Something needs a look. See the list above.' : 'The scan could not finish.'}`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('close', () => process.exit(code));
    rl.question('Press Enter to close this window. ', () => rl.close());
}

const args = process.argv.slice(2).filter((a) => a !== '--pause');
const pause = process.argv.includes('--pause');
const extra = [];
let target = '';
for (const a of args) {
    if (a === '--html' || a === '--history' || a === '--json') extra.push(a);
    else if (!target) target = normalizeInputPath(a);
}

if (target) {
    runScan(target, extra);
} else {
    console.log('Drag and drop any project folder onto Scan-Folder-Drop.bat to scan it locally.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('Or paste a folder path and press Enter: ', (answer) => {
        rl.close();
        const cleaned = normalizeInputPath(answer);
        if (!cleaned) {
            console.error('[FAIL-CLOSED] No folder path provided.');
            process.exit(2);
        }
        runScan(cleaned, extra);
    });
}
