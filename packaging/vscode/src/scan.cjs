'use strict';
/**
 * Xoras Sentry for VS Code: the scanner logic, with no editor code in it, so it can be
 * tested with plain Node. Runs Sentry's own patterns and gitleaks' 222 rules on the text
 * of one file and returns where each finding is, never what it is: no value, no context.
 */
const path = require('path');
const { scanPolyglotText } = require('../../../packages/core/src/scanner.cjs');
const { getSecretPatterns } = require('../../../packages/core/src/policy.cjs');
const leakRules = require('../../../packages/core/src/leak_rules/index.cjs');

const MAX_BYTES = 2 * 1024 * 1024; // bigger files are left to the command line

function nice(type) { return String(type || 'secret').replace(/[_-]+/g, ' ').replace(/\b(api|aws|gcp|jwt|pem|ssh|url|uri|id)\b/gi, (m) => m.toUpperCase()); }

/**
 * Scan one document's text.
 * @param {string} text the file's contents
 * @param {string} relPath its path relative to the workspace (used by rules that look at file names)
 * @param {string} [root] the workspace folder (for its .sentry-schema.json, if any)
 * @returns {{line:number,startCol:number,endCol:number,type:string,engine:string,message:string}[]}
 *   line is 0-based; columns are 0-based on that line.
 */
function scanDocument(text, relPath, root) {
    if (typeof text !== 'string' || !text || Buffer.byteLength(text) > MAX_BYTES) return [];
    const rel = String(relPath || 'untitled').replace(/\\/g, '/');
    const lines = text.split('\n');
    const found = [];
    try {
        scanPolyglotText(text, rel, getSecretPatterns(root || path.dirname(rel)), found);
    } catch (_e) { /* a pattern problem must never break the editor */ }
    let leaks = [];
    try { leaks = leakRules.scanText(text, rel); } catch (_e) { leaks = []; }
    const out = [];
    const seen = new Set();
    const span = (line, fromCol) => {
        const s = lines[line] || '';
        const first = Math.max(fromCol, s.length - s.trimStart().length);
        const end = s.trimEnd().length;
        return [Math.min(first, end), Math.max(end, first)];
    };
    // The rules' redacted context shows exactly where the value sits on its line: the text
    // before <REDACTED> and after it. Use that to underline just the value, never reading it out.
    const exact = (line, ctx) => {
        const s = lines[line] || '';
        const parts = typeof ctx === 'string' ? ctx.split('<REDACTED>') : [];
        if (parts.length !== 2) return null;
        const at = s.indexOf(parts[0]);
        if (at < 0) return null;
        const start = at + parts[0].length;
        const end = parts[1] ? s.indexOf(parts[1], start) : s.trimEnd().length;
        return end > start ? [start, end] : null;
    };
    for (const f of leaks) {
        const line = Math.max(0, (f.line || 1) - 1);
        const [startCol, endCol] = exact(line, f.trace && f.trace.context) || span(line, Math.max(0, (f.column || 2) - 2));
        out.push({ line, startCol, endCol, type: f.type, engine: 'gitleaks-rules', message: message(f.type) });
        seen.add(line);
    }
    for (const f of found) {
        const line = Math.max(0, (f.line || 1) - 1);
        if (seen.has(line)) continue; // one underline per line is enough
        const [startCol, endCol] = span(line, 0);
        out.push({ line, startCol, endCol, type: f.type, engine: 'sentry', message: message(f.type) });
        seen.add(line);
    }
    return out.sort((a, b) => a.line - b.line);
}

function message(type) {
    return `Xoras Sentry: this looks like a ${nice(type)}. Keep keys out of code: load it from an environment variable or a secret store. If it was ever committed, replace it where it came from.`;
}

module.exports = { scanDocument, MAX_BYTES };
