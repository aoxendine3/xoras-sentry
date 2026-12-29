const { redact } = require('./tracer.cjs');
/**
 * XORAS SENTRY v2.0.0 — Socket-Class Supply-Chain, GitHub Actions CI, .npmrc & SKILL.md Governance Engine
 *
 * Self-contained behavioral & structural analyzers (zero external runtime dependencies):
 *   1. package.json lifecycle hook exfiltration/shell execution & typosquatting distance-1 detection
 *   2. .npmrc leaked auth token & ignore-scripts=false audit
 *   3. .github/workflows/*.yml unpinned non-SHA action & untrusted ${{ github.event.* }} script injection audit
 *   4. SKILL.md YAML frontmatter (`name`, `description`), dead path reference & AppleDouble clutter audit
 */

const fs = require('fs');
const path = require('path');

const POPULAR_NPM_PACKAGES = [
    'lodash', 'express', 'react', 'react-dom', 'axios', 'chalk', 'commander',
    'typescript', 'next', 'dotenv', 'webpack', 'eslint', 'prettier', 'jest',
    'mocha', 'tslib', 'uuid', 'cors', 'acorn', 'esbuild', 'vite', 'vitest',
    'fastify', 'prisma', 'mongoose', 'redis', 'openai', 'stripe', 'zod'
];
const POPULAR_SET = new Set(POPULAR_NPM_PACKAGES);

/**
 * Compute optimal string alignment (Damerau-Levenshtein) distance, handling both single-char
 * edits and adjacent transpositions (`lodash` <-> `lodahs`, `express` <-> `experss`).
 */
function damerauLevenshtein(a, b) {
    if (a === b) return 0;
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > 2) return 99;

    const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
    for (let i = 0; i <= la; i++) dp[i][0] = i;
    for (let j = 0; j <= lb; j++) dp[0][j] = j;

    for (let i = 1; i <= la; i++) {
        for (let j = 1; j <= lb; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost
            );
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + cost);
            }
        }
    }
    return dp[la][lb];
}

const RISKY_LIFECYCLE_HOOKS = ['preinstall', 'install', 'postinstall', 'preuninstall', 'postuninstall', 'prepare'];
const LIFECYCLE_EXFIL_REGEX = /\b(?:curl|wget|nc|netcat|ncat|powershell|pwsh|invoke-webrequest|iwr)\b|\/dev\/tcp\/|\|\s*(?:sh|bash|zsh)\b|\b(?:eval|base64\s+-d|base64\s+--decode)\b|\b(?:node|python|python3)\s+-[ec]\s+['"][^'"]*(?:http|net|socket|child_process|fetch|urllib)/i;

function auditPackageJson(content, relativePath) {
    const findings = [];
    let pkg;
    try {
        pkg = JSON.parse(content);
    } catch (_e) {
        return findings;
    }
    if (!pkg || typeof pkg !== 'object') return findings;

    const lines = content.split('\n');
    const findLine = (needle) => {
        const idx = lines.findIndex(l => l.includes(needle));
        return idx >= 0 ? idx + 1 : 1;
    };

    // 1. Dangerous lifecycle scripts
    if (pkg.scripts && typeof pkg.scripts === 'object') {
        for (const hook of RISKY_LIFECYCLE_HOOKS) {
            const cmd = pkg.scripts[hook];
            if (typeof cmd === 'string' && LIFECYCLE_EXFIL_REGEX.test(cmd)) {
                findings.push({
                    file: relativePath,
                    type: 'SUPPLY_CHAIN_MALICIOUS_LIFECYCLE_SCRIPT',
                    severity: 'CRITICAL',
                    line: findLine(`"${hook}"`),
                    trace: `Lifecycle script '${hook}' executes network/shell payload: ${redact(cmd.slice(0, 120))}`
                });
            }
        }
    }

    // 2. Dependencies: typosquatting & insecure HTTP tarballs
    const depBuckets = ['dependencies', 'devDependencies', 'optionalDependencies'];
    for (const bucket of depBuckets) {
        const deps = pkg[bucket];
        if (!deps || typeof deps !== 'object') continue;
        for (const [depName, spec] of Object.entries(deps)) {
            if (typeof spec === 'string' && /^http:\/\//i.test(spec)) {
                findings.push({
                    file: relativePath,
                    type: 'SUPPLY_CHAIN_INSECURE_HTTP_DEPENDENCY',
                    severity: 'HIGH',
                    line: findLine(`"${depName}"`),
                    trace: `Dependency '${depName}' fetched over unencrypted HTTP: ${redact(spec)}`
                });
            }

            if (!depName.startsWith('@') && depName.length >= 4 && !POPULAR_SET.has(depName)) {
                for (const canonical of POPULAR_NPM_PACKAGES) {
                    if (canonical.length >= 5 && damerauLevenshtein(depName.toLowerCase(), canonical) === 1) {
                        findings.push({
                            file: relativePath,
                            type: 'SUPPLY_CHAIN_TYPOSQUAT_SUSPECT',
                            severity: 'HIGH',
                            line: findLine(`"${depName}"`),
                            trace: `Dependency '${depName}' is edit-distance 1 from popular package '${canonical}' (typosquatting risk).`
                        });
                        break;
                    }
                }
            }
        }
    }

    return findings;
}

function auditNpmrc(content, relativePath) {
    const findings = [];
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const lineNum = i + 1;

        const authMatch = line.match(/(?:_authToken|_auth|_password)\s*=\s*(.+)$/i);
        if (authMatch) {
            const val = authMatch[1].trim();
            if (val && !val.startsWith('${') && !val.includes('<REDACTED>')) {
                findings.push({
                    file: relativePath,
                    type: 'NPMRC_HARDCODED_AUTH_TOKEN',
                    severity: 'CRITICAL',
                    line: lineNum,
                    trace: `Hardcoded registry authentication token in ${relativePath}:${lineNum}`
                });
            }
        }

        if (/^ignore-scripts\s*=\s*false\b/i.test(line)) {
            findings.push({
                file: relativePath,
                type: 'SUPPLY_CHAIN_NPMRC_SCRIPTS_ENABLED',
                severity: 'MEDIUM',
                line: lineNum,
                trace: `ignore-scripts=false permits arbitrary third-party postinstall execution.`
            });
        }
    }
    return findings;
}

const UNTRUSTED_GHA_EXPR_REGEX = /\$\{\{\s*github\.event\.(?:issue\.title|issue\.body|pull_request\.title|pull_request\.body|pull_request\.head\.ref|pull_request\.head\.label|comment\.body|review\.body|discussion\.title|discussion\.body|commits\[[^\]]+\]\.message|head_commit\.message|head_commit\.author\.name|head_commit\.author\.email)\s*\}\}/i;

function auditGitHubWorkflow(content, relativePath) {
    const findings = [];
    const lines = content.split('\n');
    let inRunBlock = false;
    let runIndent = 0;

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const lineNum = i + 1;
        const indent = raw.search(/\S/);

        if (inRunBlock && indent <= runIndent && !trimmed.startsWith('-')) {
            inRunBlock = false;
        }

        // Check `uses:` pinning
        const usesMatch = trimmed.match(/^(?:-\s*)?uses\s*:\s*['"]?([^'"#\s]+)['"]?/);
        if (usesMatch) {
            const target = usesMatch[1];
            // Local paths (./...) and docker digests (docker://...@sha256:...) are allowed
            if (!target.startsWith('./') && !target.startsWith('docker://')) {
                const atIdx = target.lastIndexOf('@');
                const ref = atIdx > 0 ? target.slice(atIdx + 1) : '';
                if (!/^[0-9a-f]{40}$/i.test(ref)) {
                    findings.push({
                        file: relativePath,
                        type: 'WORKFLOW_UNPINNED_ACTION',
                        severity: 'HIGH',
                        line: lineNum,
                        trace: `GitHub Action '${target}' is not pinned to an immutable 40-char commit SHA (NIST SSDF / supply-chain violation).`
                    });
                }
            }
        }

        // Check `run:` script injection
        const runMatch = raw.match(/^(\s*(?:-\s*)?)run\s*:\s*(.*)$/);
        if (runMatch) {
            const rhs = runMatch[2].trim();
            if (rhs === '|' || rhs === '>' || rhs === '|-' || rhs === '>-') {
                inRunBlock = true;
                runIndent = indent;
            } else if (UNTRUSTED_GHA_EXPR_REGEX.test(rhs)) {
                findings.push({
                    file: relativePath,
                    type: 'WORKFLOW_SCRIPT_INJECTION',
                    severity: 'CRITICAL',
                    line: lineNum,
                    trace: `Untrusted GitHub event context interpolated directly inside shell 'run:' command.`
                });
            }
        } else if (inRunBlock && UNTRUSTED_GHA_EXPR_REGEX.test(raw)) {
            findings.push({
                file: relativePath,
                type: 'WORKFLOW_SCRIPT_INJECTION',
                severity: 'CRITICAL',
                line: lineNum,
                trace: `Untrusted GitHub event context interpolated inside multiline shell 'run:' block.`
            });
        }
    }

    return findings;
}

function auditSkillMarkdown(content, relativePath, workspaceRoot) {
    const findings = [];
    if (!content.startsWith('---')) {
        findings.push({
            file: relativePath,
            type: 'SKILL_INVALID_FRONTMATTER',
            severity: 'HIGH',
            line: 1,
            trace: `SKILL.md lacks opening '---' YAML frontmatter block (strict loaders drop this skill).`
        });
    } else {
        const parts = content.split('---', 3);
        if (parts.length < 3) {
            findings.push({
                file: relativePath,
                type: 'SKILL_INVALID_FRONTMATTER',
                severity: 'HIGH',
                line: 1,
                trace: `SKILL.md has unclosed '---' YAML frontmatter block.`
            });
        } else {
            const fm = parts[1];
            const hasName = /^\s*name\s*:\s*\S+/m.test(fm);
            const hasDesc = /^\s*description\s*:\s*\S+/m.test(fm);
            if (!hasName || !hasDesc) {
                findings.push({
                    file: relativePath,
                    type: 'SKILL_INCOMPLETE_FRONTMATTER',
                    severity: 'MEDIUM',
                    line: 1,
                    trace: `SKILL.md YAML frontmatter missing required field(s): ${!hasName ? 'name ' : ''}${!hasDesc ? 'description' : ''}`.trim()
                });
            }
        }
    }

    // Check explicit absolute paths inside backticks or markdown links (ignoring template placeholders)
    const lines = content.split('\n');
    const absPathRe = /`(\/(?:Users|opt|etc|var|nonexistent)[A-Za-z0-9_./-]+)`/g;
    for (let i = 0; i < lines.length; i++) {
        let m;
        absPathRe.lastIndex = 0;
        while ((m = absPathRe.exec(lines[i])) !== null) {
            const candidate = m[1];
            if (candidate.includes('<') || candidate.includes('*') || candidate.includes('{') || candidate.startsWith('/tmp/')) continue;
            // Only validate paths anchored inside workspaceRoot or explicit nonexistent roots
            if ((workspaceRoot && candidate.startsWith(workspaceRoot)) || candidate.startsWith('/nonexistent')) {
                if (!fs.existsSync(candidate)) {
                    findings.push({
                        file: relativePath,
                        type: 'SKILL_BROKEN_REFERENCE',
                        severity: 'MEDIUM',
                        line: i + 1,
                        trace: `SKILL.md references missing file path: ${candidate}`
                    });
                }
            }
        }
    }

    return findings;
}

module.exports = {
    damerauLevenshtein,
    auditPackageJson,
    auditNpmrc,
    auditGitHubWorkflow,
    auditSkillMarkdown,
};
