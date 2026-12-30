'use strict';
/**
 * Sentry's leak-rule layer: gitleaks' full rule pack (see gitleaks-rules.json for
 * the upstream tag, commit and SHA-256) run by engine.cjs, with findings shaped
 * like Sentry's own and secrets never carried out of this module.
 */

const path = require('path');
const crypto = require('crypto');
const { loadRulePack, detect } = require('./engine.cjs');
const { classifyCandidate } = require('./morphology.cjs');

const ENGINE = 'gitleaks-rules';
let cached = null;

function rulePack() {
    if (!cached) {
        const pack = require('./gitleaks-rules.json');
        cached = { cfg: loadRulePack(pack), upstream: pack.upstream, ruleCount: pack.rules.length };
    }
    return cached;
}

function redactLine(line, secret) {
    let out = line;
    if (secret) out = out.split(secret).join('<REDACTED>');
    out = out.replace(/[A-Za-z0-9+/=_-]{16,}/g, '<REDACTED>');
    return out.length > 160 ? out.slice(0, 160) + '…' : out;
}

function shape(f, file, commit) {
    return {
        file,
        type: f.ruleId,
        line: f.startLine,
        endLine: f.endLine,
        column: f.startColumn,
        engine: ENGINE,
        ...(commit ? { commit: commit.slice(0, 7), commitSha: commit } : {}),
        // gitleaks-style fingerprint, with the secret replaced by a one-way digest
        fingerprint: `${commit ? commit.slice(0, 7) + ':' : ''}${file}:${f.ruleId}:${f.startLine}:${crypto.createHash('sha256').update(f.secret).digest('hex').slice(0, 12)}`,
        trace: {
            description: f.description,
            context: redactLine(f.line.trim(), f.secret),
            tags: f.tags,
            entropy: Number(f.entropy.toFixed(3)),
        },
    };
}

const SLICE = 1024 * 1024;
const SLICE_OVERLAP = 16 * 1024;

/**
 * One unbroken run of many megabytes (an encrypted vault, a data blob) is more than the regular
 * expression engine can backtrack over, and it throws. Such a file is read in overlapping slices
 * instead, so it neither stops the scan nor hides what else is in it.
 */
function detectAnySize(cfg, frag) {
    try { return detect(cfg, frag); } catch (e) {
        if (!(e instanceof RangeError) || frag.raw.length <= SLICE) throw e;
    }
    const raw = Buffer.isBuffer(frag.raw) ? frag.raw : Buffer.from(frag.raw, 'utf8');
    const seen = new Set();
    const out = [];
    let line = frag.startLine;
    for (let at = 0; ; at += SLICE - SLICE_OVERLAP) {
        for (const f of detect(cfg, { ...frag, raw: raw.subarray(at, at + SLICE), startLine: line })) {
            const id = `${f.ruleId}:${f.startLine}:${f.secret}`;
            if (!seen.has(id)) { seen.add(id); out.push(f); }
        }
        if (at + SLICE >= raw.length) return out;
        for (let i = at; i < at + SLICE - SLICE_OVERLAP; i++) if (raw[i] === 10) line++;
    }
}

/**
 * Scan one file's contents (Buffer or string). Pass raw = '' for binary files:
 * path-only rules (for example .p12 / .pfx key stores) still fire.
 */
function scanText(raw, relPath, opts = {}) {
    const { cfg } = rulePack();
    const file = relPath.replace(/\\/g, '/');
    const found = detectAnySize(cfg, { raw, filePath: file, commit: opts.commit, startLine: opts.startLine === undefined ? 1 : opts.startLine });
    const tuned = opts.rawParity ? found : found.filter((f) => {
        if (f.ruleId !== 'generic-api-key') return true;
        return classifyCandidate(f.secret).classification !== 'HUMAN_COMPOUND_IDENTIFIER';
    });
    return tuned.map((f) => shape(f, file, opts.commit));
}

/**
 * Merge leak-rule findings into Sentry's list. Where Sentry's own detector already
 * reported the same file and line, the rule id is attached to that finding instead
 * of reporting the leak twice; everything else is added.
 */
function mergeFindings(hardcodedSecrets, leakFindings) {
    let added = 0;
    for (const lf of leakFindings) {
        const native = hardcodedSecrets.find((s) => s.engine !== ENGINE && s.file === lf.file && s.line === lf.line
            && (s.commit || '') === (lf.commit || ''));
        if (native) {
            native.alsoMatchedBy = native.alsoMatchedBy || [];
            if (!native.alsoMatchedBy.includes(lf.type)) native.alsoMatchedBy.push(lf.type);
            continue;
        }
        if (hardcodedSecrets.some((s) => s.engine === ENGINE && s.fingerprint === lf.fingerprint)) continue;
        hardcodedSecrets.push(lf);
        added++;
    }
    return added;
}

module.exports = { scanText, mergeFindings, rulePack, ENGINE };
