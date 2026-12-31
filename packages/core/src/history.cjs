const { spawn, spawnSync } = require('child_process');
const leakRules = require('./leak_rules/index.cjs');
const { scanCredentialFile } = require('./credential_files.cjs');
const { loadGitleaksIgnore, applyGitleaksIgnore } = require('./leak_rules/gitleaksignore.cjs');

const JS_TS_RE = /\.(?:js|jsx|ts|tsx|mjs|cjs)$/i;
const AST_MAX_BYTES = 2097152;

/**
 * Read blobs with one `git cat-file --batch`. specs: ["<commit>:<path>", ...].
 * Resolves Map spec -> Buffer (missing objects are left out).
 */
function readBlobs(targetDir, specs) {
    return new Promise((resolve) => {
        const out = new Map();
        if (!specs.length) return resolve(out);
        const cat = spawn('git', ['cat-file', '--batch'], { cwd: targetDir });
        let buf = Buffer.alloc(0);
        let k = 0;
        let need = -1;
        cat.stdout.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            for (;;) {
                if (need < 0) {
                    const nl = buf.indexOf(10);
                    if (nl < 0) return;
                    const header = buf.toString('latin1', 0, nl);
                    buf = buf.subarray(nl + 1);
                    if (/ missing$| ambiguous$/.test(header)) { k++; continue; }
                    need = parseInt(header.split(' ')[2], 10);
                }
                if (buf.length < need + 1) return;
                out.set(specs[k++], buf.subarray(0, need));
                buf = buf.subarray(need + 1);
                need = -1;
            }
        });
        cat.on('close', () => resolve(out));
        cat.on('error', () => resolve(out));
        cat.stdin.on('error', () => {});
        cat.stdin.end(specs.map((x) => x + '\n').join(''));
    });
}

/**
 * Audit Git history for leaked credentials (streaming, no limits).
 *
 * Reads every commit reachable from any ref, with the same `git log` gitleaks uses
 * (`-p -U0 --full-history --all --diff-filter=tuxdb`), plus `--remerge-diff`, so
 * lines a person wrote by hand while resolving a merge are read too (gitleaks
 * shows merges no diff and never reads them). Each hunk's added lines go through
 * gitleaks' full rule pack as one fragment, exactly as gitleaks builds it, and
 * every added line also goes through Sentry's own patterns.
 *
 * Output bytes are kept as bytes (latin1), so line and column numbers match git's.
 */
function unquoteGitPath(p) {
    if (!p.startsWith('"')) return p;
    const body = p.slice(1, -1);
    const bytes = [];
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c !== '\\') { bytes.push(c.charCodeAt(0) & 0xff); continue; }
        const n = body[++i];
        const simple = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
        if (n in simple) { bytes.push(simple[n]); continue; }
        if (/[0-7]/.test(n)) { bytes.push(parseInt(body.substr(i, 3), 8) & 0xff); i += 2; continue; }
        bytes.push(n.charCodeAt(0) & 0xff);
    }
    return Buffer.from(bytes).toString('latin1');
}

/**
 * Find the git directory for `dir` without running git: walk up to the first
 * `.git` (a folder, or a file pointing at one). Returns null when there is none.
 */
function findGitDir(dir) {
    const fs = require('fs');
    const path = require('path');
    let cur = path.resolve(dir);
    for (;;) {
        const g = path.join(cur, '.git');
        try {
            const st = fs.lstatSync(g);
            if (st.isDirectory()) return g;
            if (st.isFile()) {
                const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'));
                if (m) return path.resolve(cur, m[1].trim());
            }
        } catch (_e) { /* keep walking up */ }
        const up = path.dirname(cur);
        if (up === cur) return null;
        cur = up;
    }
}

/**
 * macOS only: count files in the git directory that iCloud has moved off the Mac
 * ("dataless"). git blocks on such a file until iCloud downloads it, which may
 * never happen, so the history scan would hang. `find -flags` reads only file
 * flags and never triggers a download.
 */
function icloudOnlyGitFiles(targetDir) {
    if (process.platform !== 'darwin') return { count: 0 };
    const gitDir = findGitDir(targetDir);
    if (!gitDir) return { count: 0 };
    const r = spawnSync('/usr/bin/find', [gitDir, '-flags', '+dataless'], { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
    const files = (r.stdout || '').split('\n').filter(Boolean);
    return { count: files.length, gitDir, partial: !!r.signal };
}

async function auditHistory(targetDir, patterns, options = {}) {
    if (!options.allowIcloud) {
        const ic = icloudOnlyGitFiles(targetDir);
        if (ic.count > 0) {
            const findings = [];
            findings.commitsTotal = 0; findings.commitsScanned = 0; findings.hunksScanned = 0;
            findings.icloudOnly = ic.count;
            findings.gitError = `${ic.count}${ic.partial ? '+' : ''} file(s) in ${ic.gitDir} are stored only in iCloud, so git would wait for them to download. ` +
                `Download them first (brctl download "${ic.gitDir}", or open the folder in Finder and choose Download Now), ` +
                'move the project out of iCloud, or pass --allow-icloud to wait for iCloud.';
            return findings;
        }
    }
    return new Promise((resolve) => {
        const findings = [];
        const seen = new Set();
        const args = ['-c', 'core.quotepath=off', 'log', '-p', '-U0', '--full-history', '--all', '--diff-filter=tuxdb',
            '--remerge-diff', '--no-color', '--no-ext-diff', '--no-textconv', '--format=commit %H'];
        const gitLog = spawn('git', args, { cwd: targetDir });

        let commit = '';
        let file = '';          // latin1 byte string of the new path
        let skipFile = false;   // deleted or binary
        let inHunk = false;
        let hunkStart = 0;
        let hunkRaw = '';
        let lastWasAdd = false;
        let addedSoFar = 0;
        let commitsSeen = 0;
        let hunksRead = 0;
        const jsAdded = new Map(); // "<commit>\0<path>" -> Set of line numbers that commit added

        const flushHunk = () => {
            if (inHunk && hunkRaw && file && !skipFile) {
                hunksRead++;
                const leaks = leakRules.scanText(Buffer.from(hunkRaw, 'latin1'), Buffer.from(file, 'latin1').toString('utf8'),
                    { commit, startLine: hunkStart });
                leakRules.mergeFindings(findings, leaks);
                const name = Buffer.from(file, 'latin1').toString('utf8');
                for (const c of scanCredentialFile(Buffer.from(hunkRaw, 'latin1').toString('utf8'), name)) {
                    const line = c.line + hunkStart - 1;
                    if (findings.some((x) => x.commitSha === commit && x.file === name && x.line === line)) continue;
                    findings.push({ ...c, line, commit: commit.slice(0, 7), commitSha: commit });
                }
            }
            inHunk = false; hunkRaw = ''; lastWasAdd = false; addedSoFar = 0;
        };

        const onLine = (line) => {
            if (line.startsWith('commit ') && !inHunk) {
                commit = line.substring(7).trim(); commitsSeen++; file = ''; return;
            }
            if (line.startsWith('commit ') && inHunk && /^commit [0-9a-f]{40,64}$/.test(line)) {
                flushHunk(); commit = line.substring(7).trim(); commitsSeen++; file = ''; return;
            }
            if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
                flushHunk(); file = ''; skipFile = false; return;
            }
            if (!inHunk) {
                if (line.startsWith('+++ ')) {
                    const p = line.substring(4);
                    if (p === '/dev/null') { skipFile = true; file = ''; }
                    else {
                        const u = unquoteGitPath(p);
                        file = u.startsWith('b/') ? u.substring(2) : u;
                        if (file.endsWith('gitleaks-rules.json') || file.endsWith('vendor/acorn_bundle.cjs')) {
                            skipFile = true;
                        }
                    }
                    return;
                }
                if (line.startsWith('deleted file mode')) { skipFile = true; return; }
                if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) { skipFile = true; return; }
            }
            if (line.startsWith('@@ ')) {
                flushHunk();
                const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
                if (m) { inHunk = true; hunkStart = parseInt(m[1], 10); }
                return;
            }
            if (!inHunk) return;
            if (line.startsWith('+')) {
                const added = line.substring(1);
                hunkRaw += added + '\n';
                lastWasAdd = true;
                const lineNo = hunkStart + addedSoFar;
                addedSoFar++;
                if (!file || skipFile) return;
                const text = Buffer.from(added, 'latin1').toString('utf8');
                const fileUtf8 = Buffer.from(file, 'latin1').toString('utf8');
                if (JS_TS_RE.test(fileUtf8) && !fileUtf8.includes('\n')) {
                    const key = commit + '\0' + fileUtf8;
                    if (!jsAdded.has(key)) jsAdded.set(key, new Set());
                    jsAdded.get(key).add(lineNo);
                }
                for (const pattern of patterns) {
                    pattern.regex.lastIndex = 0;
                    if (pattern.regex.test(text)) {
                        const key = `${commit}|${fileUtf8}|${lineNo}|${pattern.name}`;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        findings.push({ file: fileUtf8, commit: commit.slice(0, 7), commitSha: commit, type: pattern.name, line: lineNo });
                    }
                }
                return;
            }
            if (line.startsWith('\\')) {
                // "\ No newline at end of file" applies to the line just before it
                if (lastWasAdd && hunkRaw.endsWith('\n')) hunkRaw = hunkRaw.slice(0, -1);
                return;
            }
            lastWasAdd = false;
        };

        let pending = Buffer.alloc(0);
        gitLog.stdout.on('data', (chunk) => {
            let buf = pending.length ? Buffer.concat([pending, chunk]) : chunk;
            let start = 0;
            for (let i = buf.indexOf(10, start); i !== -1; i = buf.indexOf(10, start)) {
                onLine(buf.toString('latin1', start, i));
                start = i + 1;
            }
            pending = buf.subarray(start);
        });
        gitLog.stdout.on('end', () => {
            if (pending.length) onLine(pending.toString('latin1'));
            flushHunk();
        });

        let stderr = '';
        gitLog.stderr.on('data', (d) => { stderr += d; });
        gitLog.on('close', async (code) => {
            // JS/TS files: parse the whole file as that commit left it, so keys split across
            // string pieces or hidden in computed values are found in history too. Only
            // findings on lines that commit added are reported, so a key is reported once,
            // where it came in, not again at every later commit that touches the file.
            if (jsAdded.size) {
                const { deepAudit } = require('./scanner.cjs');
                const keys = [...jsAdded.keys()];
                const specs = keys.map((k) => k.replace('\0', ':'));
                const blobs = await readBlobs(targetDir, specs);
                keys.forEach((key, idx) => {
                    const blob = blobs.get(specs[idx]);
                    if (!blob || blob.length > AST_MAX_BYTES || blob.includes(0)) return;
                    const [c, f] = key.split('\0');
                    const found = [];
                    try { deepAudit(blob.toString('utf8'), new Map(), found, f, patterns); } catch (_e) { return; }
                    const lines = jsAdded.get(key);
                    for (const x of found) {
                        if (typeof x.line !== 'number' || !lines.has(x.line)) continue;
                        const c7 = c.slice(0, 7);
                        if (findings.some((y) => y.commit === c7 && y.file === f && y.line === x.line && (y.type === x.type || !y.engine))) continue;
                        findings.push({ file: f, commit: c7, commitSha: c, type: x.type, line: x.line, via: 'ast', ...(x.trace ? { trace: x.trace } : {}) });
                    }
                });
                findings.jsFilesParsed = keys.length;
            }
            // git log shows only commits that change a file; count every commit too, so the
            // report can say how many there are in all (empty commits hold nothing to read).
            const total = spawnSync('git', ['rev-list', '--all', '--count'], { cwd: targetDir, encoding: 'utf8' });
            findings.commitsTotal = total.status === 0 ? parseInt(total.stdout.trim(), 10) : commitsSeen;
            findings.commitsScanned = commitsSeen;
            if (options.useGitleaksIgnore !== false) {
                const ig = loadGitleaksIgnore(targetDir);
                if (ig.file) {
                    const r = applyGitleaksIgnore(findings, ig);
                    findings.length = 0;
                    findings.push(...r.kept);
                    findings.gitleaksIgnore = { entries: ig.entries.size, invalid: ig.invalid.length, ignored: r.ignored, unused: r.unused.length };
                }
            }
            findings.hunksScanned = hunksRead;
            if (code !== 0) findings.gitError = (stderr.trim().split('\n')[0] || `git exited ${code}`);
            resolve(findings);
        });
        gitLog.on('error', (e) => {
            console.warn(`[L4_HISTORY] Warning: Could not audit history: ${e.message}`);
            findings.gitError = e.message;
            resolve(findings);
        });
    });
}

module.exports = { auditHistory, icloudOnlyGitFiles, findGitDir };
