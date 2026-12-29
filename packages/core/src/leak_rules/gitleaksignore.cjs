'use strict';
/**
 * .gitleaksignore, read the way gitleaks v8.30.1 reads it (detect.AddGitleaksIgnore,
 * detect.AddFinding): one fingerprint per line, `#` comments and blank lines skipped,
 *   file:rule-id:start-line             ignored in every commit and in the tree
 *   commit:file:rule-id:start-line      ignored in that commit only (full SHA)
 * Backslashes in the path are read as `/`. Anything else is reported as invalid.
 *
 * Unlike gitleaks, nothing is dropped silently: every ignored finding is counted and
 * listed (without its secret), and entries that never matched anything are listed too,
 * so a stale ignore file cannot hide a new leak on a line that moved.
 */
const fs = require('fs');
const path = require('path');

function loadGitleaksIgnore(dir) {
    const file = path.join(dir, '.gitleaksignore');
    const res = { file: null, entries: new Set(), invalid: [] };
    let st;
    try { st = fs.lstatSync(file); } catch (_e) { return res; }
    if (!st.isFile()) return res; // a symlink or folder named .gitleaksignore is not read
    res.file = file;
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const s = line.split(':');
        if (s.length === 3) s[0] = s[0].replace(/\\/g, '/');
        else if (s.length === 4) s[1] = s[1].replace(/\\/g, '/');
        else { res.invalid.push(line); continue; }
        res.entries.add(s.join(':'));
    }
    return res;
}

/**
 * Split findings into kept and ignored. A finding is ignored when a fingerprint names
 * it under any id it was reported with: its gitleaks rule id (its own, or one in
 * `alsoMatchedBy` on a Sentry finding), or Sentry's own type (e.g. `AWS`), so findings
 * only Sentry makes can be marked as known in the same file.
 */
function applyGitleaksIgnore(findings, ignore) {
    const kept = [], ignored = [], used = new Set();
    if (!ignore.entries.size) return { kept: findings, ignored, unused: [] };
    for (const f of findings) {
        const rules = [f.type, ...(f.alsoMatchedBy || [])];
        let hit = null;
        for (const r of rules) {
            const global = `${f.file}:${r}:${f.line}`;
            if (ignore.entries.has(global)) { hit = global; break; }
            if (f.commitSha) {
                const one = `${f.commitSha}:${f.file}:${r}:${f.line}`;
                if (ignore.entries.has(one)) { hit = one; break; }
            }
        }
        if (hit) { used.add(hit); ignored.push({ file: f.file, line: f.line, type: f.type, ...(f.commit ? { commit: f.commit } : {}), fingerprint: hit }); }
        else kept.push(f);
    }
    return { kept, ignored, unused: [...ignore.entries].filter((e) => !used.has(e)) };
}

module.exports = { loadGitleaksIgnore, applyGitleaksIgnore };
