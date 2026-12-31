#!/usr/bin/env node
/**
 * XORAS SENTRY v2.0.0 — Self-Contained Polyglot AST, Entropy, Supply-Chain, CI & Skill Scanner
 * Zero external npm runtime dependencies required: uses bundled Acorn + zero-dep TS/JSX normalizer.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const v8 = require('v8');

let acorn;
let walk;
try {
    const bundled = require('../vendor/acorn_bundle.cjs');
    acorn = bundled.acorn;
    walk = bundled.walk;
} catch (_e) {
    acorn = require('acorn');
    walk = require('acorn-walk');
}

const { getIgnoreList, loadConfig, getSecretPatterns, auditComplianceZone } = require('./policy.cjs');
const { auditEntropy } = require('./entropy.cjs');
const { scanMalware } = require('./malware.cjs');
const { getTrace } = require('./tracer.cjs');
const { stripTypeScriptAndJsx, lexicalFallbackAudit } = require('./ts_jsx_stripper.cjs');
const {
    auditPackageJson,
    auditNpmrc,
    auditGitHubWorkflow,
    auditSkillMarkdown,
} = require('./supply_chain.cjs');
const leakRules = require('./leak_rules/index.cjs');
const { scanCredentialFile, mergeCredentialFiles } = require('./credential_files.cjs');
const { loadGitleaksIgnore, applyGitleaksIgnore } = require('./leak_rules/gitleaksignore.cjs');

// No file-count, depth or size caps: every file under the target is scanned. Files larger than
// AST_MAX_BYTES are still read in full and line-scanned; only the AST pass is skipped for them.
const AST_MAX_BYTES = 2097152;
const MAX_LINE_SCAN_WINDOW = 4096;
const WINDOW_OVERLAP = 256;
const V8_HEAP_RATIO_LIMIT = 0.92;

const JS_TS_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']);
const POLYGLOT_CODE_EXTS = new Set([
    '.py', '.rs', '.c', '.h', '.cpp', '.hpp', '.cc', '.zig', '.go',
    '.sh', '.bash', '.zsh', '.rb', '.php', '.java', '.kt', '.swift',
    '.tf', '.tfvars', '.hcl', '.dockerfile', '.properties', '.xml', '.sql', '.env',
    '.yaml', '.yml', '.json', '.toml', '.ini', '.conf', '.pem', '.key', '.txt'
]);
const LOCKFILE_NAMES = new Set([
    'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock', 'poetry.lock', 'composer.lock'
]);
// A known token prefix that is immediately split by `+` or `${`: e.g. "sk_live_" + "…" or `ghp_${x}…`.
// Such files never match the token patterns as raw text, so the AST pass must still run to join the pieces.
const SPLIT_TOKEN_FRAGMENT_RE = /(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_|sk_|rk_|sk-ant-|sk-proj-|sk-|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|AKIA|ASIA|xox[baprs]-|hf_|npm_|pypi-|AIza|SG\.|xor_|mistral-)[A-Za-z0-9_.-]{0,48}(?:['"`]\s*\+|\$\{)/;
const PLACEHOLDER_VALUE_RE = /^(?:your[_-].+|example[_-].*|<redacted>|redacted|changeme|placeholder|xxx+|todo|none|null|dummy|sk_test_\.\.\.)$/i;

const _schemaCache = new Map();
function loadSchemaDefinitions(baseDir, schemaFile) {
    const schemaPath = path.join(baseDir, schemaFile || '.sentry-schema.json');
    let key = schemaPath;
    try {
        const st = fs.statSync(schemaPath);
        key = `${schemaPath}|${st.mtimeMs}:${st.size}`;
    } catch (_e) {
        return {};
    }
    if (_schemaCache.has(key)) return _schemaCache.get(key);
    let schemas = {};
    try {
        schemas = JSON.parse(fs.readFileSync(schemaPath, 'utf8')).schemas || {};
    } catch (_e) {
        schemas = {};
    }
    if (_schemaCache.size > 128) _schemaCache.clear();
    _schemaCache.set(key, schemas);
    return schemas;
}

/**
 * Statically resolve a string expression (literals, template literals, string concatenation).
 */
function resolveStaticString(node) {
    if (!node) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') {
        return node.value;
    }
    if (node.type === 'TemplateLiteral') {
        let result = '';
        for (let i = 0; i < node.quasis.length; i++) {
            result += (node.quasis[i].value.cooked !== undefined ? node.quasis[i].value.cooked : node.quasis[i].value.raw);
            if (i < node.expressions.length) {
                const exprVal = resolveStaticString(node.expressions[i]);
                if (exprVal === null) return null;
                result += exprVal;
            }
        }
        return result;
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
        const left = resolveStaticString(node.left);
        const right = resolveStaticString(node.right);
        if (left !== null && right !== null) {
            return left + right;
        }
    }
    return null;
}

function checkUseClient(content, ast) {
    if (ast && ast.body) {
        for (let i = 0; i < Math.min(ast.body.length, 10); i++) {
            const node = ast.body[i];
            if (node.type === 'ExpressionStatement' && node.expression.type === 'Literal') {
                if (node.expression.value === 'use client' || node.directive === 'use client') {
                    return true;
                }
            }
        }
    }
    const firstSlice = content.slice(0, 600);
    return /^\s*['"]use client['"]/m.test(firstSlice);
}

/**
 * Bounded O(N) window scanner for polyglot text/config files (immune to single-line 100KB+ ReDoS).
 */
function scanPolyglotText(content, relativePath, patterns, hardcodedSecrets) {
    const quickRe = patterns._combinedQuickRegex || new RegExp(patterns.map(p => p.regex.source).join('|'), 'i');
    // PEM keys span newlines: require an actual PEM header followed by base64 key material (never regex definitions)
    const pemBlockRe = /^-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{24,}/m;
    const pemMatch = pemBlockRe.exec(content);
    if (pemMatch) {
        const lineNum = content.slice(0, pemMatch.index).split('\n').length;
        if (!hardcodedSecrets.some(s => s.file === relativePath && s.type === 'PEM_Private_Key')) {
            hardcodedSecrets.push({
                file: relativePath,
                type: 'PEM_Private_Key',
                line: lineNum,
                trace: { description: 'PEM Private Key block detected', context: '-----BEGIN * PRIVATE KEY-----' }
            });
        }
    }

    if (!quickRe.test(content)) return;

    const isExampleEnv = /(?:^|\/)\.env\.(?:example|sample|template)$/i.test(relativePath);
    const lines = content.split('\n');

    for (let idx = 0; idx < lines.length; idx++) {
        const rawLine = lines[idx];
        if (!rawLine || rawLine.length < 8) continue;
        const trimmed = rawLine.trim();
        if (trimmed.startsWith('#') && !trimmed.startsWith('#define') && !trimmed.startsWith('#!')) continue;

        const lineNum = idx + 1;
        const segments = [];
        if (rawLine.length <= MAX_LINE_SCAN_WINDOW) {
            segments.push(rawLine);
        } else {
            const step = MAX_LINE_SCAN_WINDOW - WINDOW_OVERLAP;
            for (let pos = 0; pos < rawLine.length; pos += step) {
                segments.push(rawLine.slice(pos, pos + MAX_LINE_SCAN_WINDOW));
            }
        }

        for (let sIdx = 0; sIdx < segments.length; sIdx++) {
            const seg = segments[sIdx];
            if (!quickRe.test(seg)) continue;
            for (let p = 0; p < patterns.length; p++) {
                const pat = patterns[p];
                if (pat.name === 'PEM_Private_Key') continue;
                const m = seg.match(pat.regex);
                if (m) {
                    const candidateVal = (m[1] || m[0] || '').trim();
                    if (PLACEHOLDER_VALUE_RE.test(candidateVal)) continue;
                    if (isExampleEnv && pat.name === 'Generic') continue;
                    if (!hardcodedSecrets.some(s => s.file === relativePath && s.line === lineNum && s.type === pat.name)) {
                        hardcodedSecrets.push({
                            file: relativePath,
                            type: pat.name,
                            line: lineNum,
                            trace: {
                                description: `Polyglot secret pattern (${pat.name}) matched in ${relativePath}`,
                                context: seg.slice(0, 120).replace(/[A-Za-z0-9+/=_-]{16,}/g, '<REDACTED>')
                            }
                        });
                    }
                }
            }
        }
    }
}

/**
 * Perform a deep structural AST audit of a JS/TS/JSX/TSX file.
 */
function deepAudit(content, vars, hardcodedSecrets, relativePath, patterns, cachedIgnoreList) {
    const ext = path.extname(relativePath).toLowerCase();
    const isTsOrJsx = ext === '.ts' || ext === '.tsx' || ext === '.jsx';
    const parseableContent = isTsOrJsx ? stripTypeScriptAndJsx(content, ext) : content;

    const quickRe = patterns._combinedQuickRegex || new RegExp(patterns.map(p => p.regex.source).join('|'), 'i');
    const hasPotentialSecret = quickRe.test(content);
    const hasProcessEnv = content.includes('process.env');
    const hasUseClient = checkUseClient(content, null);
    const hasSplitToken = SPLIT_TOKEN_FRAGMENT_RE.test(content);

    if (!hasPotentialSecret && !hasProcessEnv && !hasUseClient && !hasSplitToken) {
        return true;
    }

    const ignoreList = cachedIgnoreList || getIgnoreList(path.dirname(relativePath));
    const defaultSafeKeys = ['key', 'name', 'type', 'algorithm', 'side'];
    const lines = content.split('\n');

    let ast = null;
    const comments = [];
    try {
        ast = acorn.parse(parseableContent, {
            ecmaVersion: 'latest',
            sourceType: 'module',
            allowImportExportEverywhere: true,
            allowReturnOutsideFunction: true,
            locations: true,
            onComment: hasPotentialSecret ? comments : undefined
        });
    } catch (_parseErr) {
        // Deterministic zero-blindness lexical fallback for experimental TS/JSX constructs
        lexicalFallbackAudit(content, vars, hardcodedSecrets, relativePath, patterns, hasUseClient, ignoreList);
        return true;
    }

    const isClientComponent = hasUseClient || checkUseClient(content, ast);

    // Report a statically resolved string (joined from `+` or a template literal) once per line.
    const checkResolved = (node) => {
        const resolvedVal = resolveStaticString(node);
        if (typeof resolvedVal !== 'string' || PLACEHOLDER_VALUE_RE.test(resolvedVal)) return;
        const ln = node.loc?.start.line || 0;
        if (hardcodedSecrets.some(s => s.file === relativePath && s.line === ln)) return;
        for (let p = 0; p < patterns.length; p++) {
            const pattern = patterns[p];
            if (pattern.regex.test(resolvedVal)) {
                hardcodedSecrets.push({
                    file: relativePath,
                    type: pattern.name,
                    line: ln,
                    trace: getTrace(node, lines[(ln || 1) - 1] || '')
                });
                return;
            }
        }
    };

    walk.simple(ast, {
        BinaryExpression(node) {
            if (node.operator === '+') checkResolved(node);
        },
        TemplateLiteral(node) {
            if (node.expressions.length > 0) checkResolved(node);
        },
        Property(node) {
            if (node.key.type === 'Identifier' && (defaultSafeKeys.includes(node.key.name) || ignoreList.includes(node.key.name))) return;
            if (node.key.type === 'Literal' && (defaultSafeKeys.includes(node.key.value) || ignoreList.includes(node.key.value))) return;

            const resolvedVal = resolveStaticString(node.value);
            if (typeof resolvedVal === 'string' && !PLACEHOLDER_VALUE_RE.test(resolvedVal)) {
                const ln = node.value.loc?.start.line || 0;
                for (let p = 0; p < patterns.length; p++) {
                    const pattern = patterns[p];
                    if (pattern.regex.test(resolvedVal)) {
                        if (!hardcodedSecrets.some(s => s.file === relativePath && s.line === ln && s.type === pattern.name)) {
                            hardcodedSecrets.push({
                                file: relativePath,
                                type: pattern.name,
                                line: ln,
                                trace: getTrace(node.value, lines[(ln || 1) - 1] || '')
                            });
                        }
                    }
                }
            }
        },
        Literal(node) {
            if (typeof node.value === 'string' && !PLACEHOLDER_VALUE_RE.test(node.value)) {
                const ln = node.loc?.start.line || 0;
                for (let p = 0; p < patterns.length; p++) {
                    const pattern = patterns[p];
                    if (pattern.regex.test(node.value)) {
                        if (!hardcodedSecrets.some(s => s.file === relativePath && s.line === ln)) {
                            hardcodedSecrets.push({
                                file: relativePath,
                                type: pattern.name,
                                line: ln,
                                trace: getTrace(node, lines[(ln || 1) - 1] || '')
                            });
                        }
                    }
                }
            }
        },
        MemberExpression(node) {
            if (node.object.type === 'MemberExpression' && node.object.object.name === 'process' && node.object.property.name === 'env') {
                let varName = null;
                if (node.computed) {
                    varName = resolveStaticString(node.property);
                } else if (node.property.type === 'Identifier') {
                    varName = node.property.name;
                }

                const lineNum = node.loc?.start.line || 0;
                const lineContent = lines[lineNum > 0 ? lineNum - 1 : 0] || '';

                if (varName) {
                    vars.set(varName, { file: relativePath, line: lineNum, trace: getTrace(node, lineContent) });
                    if (isClientComponent && varName !== 'NODE_ENV' && !varName.startsWith('NEXT_PUBLIC_')) {
                        hardcodedSecrets.push({
                            file: relativePath,
                            type: 'CLIENT_BOUNDARY_LEAK',
                            line: lineNum,
                            trace: `Client component ('use client') exposed server environment variable: process.env.${varName}. Must be prefixed with NEXT_PUBLIC_.`
                        });
                    }
                } else if (node.computed && isClientComponent) {
                    hardcodedSecrets.push({
                        file: relativePath,
                        type: 'DYNAMIC_COMPUTED_CLIENT_LEAK',
                        line: lineNum,
                        trace: `Client component ('use client') contains dynamic computed process.env access which may expose server secrets at runtime.`
                    });
                }
            }
        },
        VariableDeclarator(node) {
            if (node.init && node.init.type === 'MemberExpression') {
                if (node.init.object.name === 'process' && node.init.property.name === 'env' && node.id.type === 'ObjectPattern') {
                    const lineNum = node.loc?.start.line || 0;
                    const lineContent = lines[lineNum > 0 ? lineNum - 1 : 0] || '';

                    node.id.properties.forEach(prop => {
                        const varName = prop.key ? (prop.key.name || prop.key.value) : null;
                        if (varName && typeof varName === 'string') {
                            vars.set(varName, { file: relativePath, line: lineNum, trace: getTrace(prop, lineContent) });
                            if (isClientComponent && varName !== 'NODE_ENV' && !varName.startsWith('NEXT_PUBLIC_')) {
                                hardcodedSecrets.push({
                                    file: relativePath,
                                    type: 'CLIENT_BOUNDARY_LEAK',
                                    line: lineNum,
                                    trace: `Client component ('use client') destructured server environment variable: { ${varName} } from process.env.`
                                });
                            }
                        }
                    });
                }
            }
        }
    });

    // Comments are invisible to the AST walk: line-scan them so a key left in `// old key: …` is caught.
    for (let c = 0; c < comments.length; c++) {
        const cm = comments[c];
        const baseLine = cm.loc?.start.line || 1;
        const cLines = String(cm.value || '').split('\n');
        for (let k = 0; k < cLines.length; k++) {
            const text = cLines[k];
            if (!text || text.length < 8) continue;
            const ln = baseLine + k;
            for (let p = 0; p < patterns.length; p++) {
                const pattern = patterns[p];
                if (pattern.name === 'Generic') continue; // prose in comments ("password: see vault") is too noisy
                const m = text.match(pattern.regex);
                if (!m || PLACEHOLDER_VALUE_RE.test((m[1] || m[0] || '').trim())) continue;
                if (hardcodedSecrets.some(s => s.file === relativePath && s.line === ln)) break;
                hardcodedSecrets.push({
                    file: relativePath,
                    type: pattern.name,
                    line: ln,
                    trace: { description: `Secret pattern (${pattern.name}) in a code comment`, context: text.slice(0, 120).replace(/[A-Za-z0-9+/=_-]{16,}/g, '<REDACTED>') }
                });
                break;
            }
        }
    }

    return true;
}

function classifyScanMode(fileName, relativePath) {
    if (fileName.startsWith('._')) return 'APPLE_DOUBLE';
    if (fileName === '.xoras-sentry-receipt.json') return 'SKIP';
    if (LOCKFILE_NAMES.has(fileName)) return 'LOCKFILE';
    if (relativePath.endsWith('vendor/acorn_bundle.cjs')) return 'SKIP';
    // Sentry's own rule pack is detector text (regexes, hashes), not secrets.
    if (relativePath.replace(/\\/g, '/').endsWith('src/leak_rules/gitleaks-rules.json')) return 'SKIP';

    if (fileName === 'package.json') return 'PACKAGE_JSON';
    if (fileName === '.npmrc' || fileName.endsWith('.npmrc')) return 'NPMRC';
    if (fileName === 'SKILL.md') return 'SKILL_MD';

    const normRel = relativePath.replace(/\\/g, '/');
    if (normRel.includes('.github/workflows/') && (fileName.endsWith('.yml') || fileName.endsWith('.yaml'))) {
        return 'GITHUB_WORKFLOW';
    }

    const ext = path.extname(fileName).toLowerCase();
    if (JS_TS_EXTS.has(ext)) return 'JS_TS';
    if (fileName === '.env' || (fileName.startsWith('.env.') && !fileName.endsWith('.md'))) return 'POLYGLOT';
    if (fileName === 'Dockerfile' || fileName.startsWith('Dockerfile.')) return 'POLYGLOT';
    if (fileName === '.pypirc' || fileName === '.netrc') return 'POLYGLOT';
    if (POLYGLOT_CODE_EXTS.has(ext)) return 'POLYGLOT';

    // Any other file: no language-specific pass, but the leak rules still read all of it.
    return 'TEXT';
}

/**
 * Detect macOS APFS SF_DATALESS (0x40000000) cloud-evicted placeholder stubs without blocking open().
 */
function isMacOsDatalessStub(stats) {
    // On Darwin APFS, evicted dataless files report positive byte size with 0 allocated 512B disk blocks
    // (small inline files < 4KB on APFS still report blocks >= 8 unless evicted or sparse; check st_flags if exposed or size > 0 && blocks === 0).
    if (process.platform === 'darwin' && stats.size > 0 && stats.blocks === 0) {
        return true;
    }
    return false;
}

async function scanFile(fullPath, workspaceRoot, state) {
    let stats;
    try {
        stats = fs.lstatSync(fullPath);
    } catch (_e) {
        return;
    }
    if (stats.isSymbolicLink()) { state.skipped.symlinks++; return; }
    if (stats.isDirectory()) return;

    const fileName = path.basename(fullPath);
    const relativePath = path.relative(workspaceRoot, fullPath);
    const normRel = relativePath.replace(/\\/g, '/');

    if (fileName.startsWith('._')) {
        if (normRel.includes('.agents/skills/') || normRel.startsWith('skills/')) {
            state.skillFindings.push({
                file: relativePath,
                type: 'SKILL_APPLEDOUBLE_CLUTTER',
                severity: 'LOW',
                line: 1,
                trace: `macOS AppleDouble sidecar file '${fileName}' detected inside skill directory.`
            });
        }
        return;
    }

    let mode = classifyScanMode(fileName, normRel);
    if (mode === 'SKIP') { state.skipped.sentryArtifacts++; return; }

    if (isMacOsDatalessStub(stats)) {
        state.skipped.dataless = (state.skipped.dataless || 0) + 1;
        return;
    }

    let rawBuf;
    try {
        rawBuf = fs.readFileSync(fullPath);
    } catch (_e) {
        return;
    }
    // Binary blobs (NUL bytes) cannot hold a readable key except a PEM block: check that, count the rest.
    if (rawBuf.includes(0)) {
        state.skipped.binary++;
        const asText = rawBuf.toString('latin1');
        if (asText.includes('-----BEGIN ') && asText.includes('PRIVATE KEY-----')) {
            scanPolyglotText(asText.replace(/\0/g, ' '), relativePath, state.patterns, state.hardcodedSecrets);
        }
        // Binary files hold no readable text, but path rules (.p12 / .pfx key stores) still apply.
        state.counters.leakRuleFindings += leakRules.mergeFindings(state.hardcodedSecrets, leakRules.scanText('', normRel));
        return;
    }

    state.counters.fileCount++;
    state.counters.byteCount += rawBuf.length;
    if (state.computeDigest) {
        const fh = crypto.createHash('sha256').update(rawBuf).digest('hex');
        state.fileDigests.push(`${normRel}:${fh}`);
    }
    const content = rawBuf.toString('utf8');

    nativeScan(content, rawBuf, mode, relativePath, workspaceRoot, state);

    // Every text file, whatever its type or size: gitleaks' full rule pack, comments included.
    state.counters.leakRuleFiles++;
    state.counters.leakRuleFindings += leakRules.mergeFindings(state.hardcodedSecrets, leakRules.scanText(rawBuf, normRel));

    // Ordinary passwords, which have no telltale shape, in the files that exist to hold them.
    mergeCredentialFiles(state.hardcodedSecrets, scanCredentialFile(content, normRel));
}

function nativeScan(content, rawBuf, mode, relativePath, workspaceRoot, state) {
    if (mode === 'TEXT') return;

    // Lockfiles and very large files: full line scan with every pattern (no AST, no entropy noise).
    if (mode === 'LOCKFILE' || rawBuf.length > Math.max(state.maxFileSize, AST_MAX_BYTES)) {
        if (rawBuf.length > Math.max(state.maxFileSize, AST_MAX_BYTES)) state.skipped.astSkippedLarge++;
        scanPolyglotText(content, relativePath, state.patterns, state.hardcodedSecrets);
        return;
    }

    if (mode === 'JS_TS') {
        deepAudit(content, state.vars, state.hardcodedSecrets, relativePath, state.patterns, state.rootIgnoreList);
        auditEntropy(content, relativePath, state.hardcodedSecrets);
        scanMalware(content, relativePath, state.hardcodedSecrets);
        const complianceViolations = auditComplianceZone(content, relativePath);
        for (let j = 0; j < complianceViolations.length; j++) {
            const v = complianceViolations[j];
            state.hardcodedSecrets.push({
                file: v.file,
                type: 'COMPLIANCE_VIOLATION',
                line: 1,
                trace: `Required: ${v.requiredZone} // Found: ${v.violation}`
            });
        }
        return;
    }

    if (mode === 'PACKAGE_JSON') {
        if (state.enableSupplyChain) {
            state.supplyChainFindings.push(...auditPackageJson(content, relativePath));
        }
        scanPolyglotText(content, relativePath, state.patterns, state.hardcodedSecrets);
        return;
    }

    if (mode === 'NPMRC') {
        if (state.enableSupplyChain) {
            state.supplyChainFindings.push(...auditNpmrc(content, relativePath));
        }
        scanPolyglotText(content, relativePath, state.patterns, state.hardcodedSecrets);
        return;
    }

    if (mode === 'GITHUB_WORKFLOW') {
        if (state.enableWorkflows) {
            state.workflowFindings.push(...auditGitHubWorkflow(content, relativePath));
        }
        scanPolyglotText(content, relativePath, state.patterns, state.hardcodedSecrets);
        return;
    }

    if (mode === 'SKILL_MD') {
        if (state.enableSkills) {
            state.skillFindings.push(...auditSkillMarkdown(content, relativePath, workspaceRoot));
        }
        scanPolyglotText(content, relativePath, state.patterns, state.hardcodedSecrets);
        return;
    }

    // General POLYGLOT file (.py, .rs, .c, .sh, .env*, .yaml, .toml, .pem, etc.)
    scanPolyglotText(content, relativePath, state.patterns, state.hardcodedSecrets);
    auditEntropy(content, relativePath, state.hardcodedSecrets);
    scanMalware(content, relativePath, state.hardcodedSecrets);
}

/**
 * Paths git ignores under the scan target (untracked + matched by .gitignore,
 * .git/info/exclude or the global excludes file). Directories end with '/'.
 * Returns null outside a git work tree or if git is unavailable, in which case
 * the scan falls back to walking everything (scanning more is the safe side).
 */
function getGitIgnoredPaths(dir) {
    const { spawnSync } = require('child_process');
    const opts = { cwd: dir, encoding: 'utf8', timeout: 15000, maxBuffer: 64 * 1024 * 1024 };
    const top = spawnSync('git', ['rev-parse', '--show-toplevel'], opts);
    if (top.status !== 0 || !top.stdout) return null;
    // Ask git only about the folder being scanned. Run from the repository root,
    // `ls-files` walks the whole work tree: when the scanned folder sits inside a
    // much larger repository (a home folder that is itself a git repo, say) that
    // walk covered everything under it and could run into the timeout.
    // Run from `dir`, git lists paths relative to `dir` and walks nothing else.
    const ls = spawnSync('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--', '.'], opts);
    if (ls.status !== 0) return null;
    const set = new Set();
    for (const rel of ls.stdout.split('\0')) {
        if (!rel) continue;
        set.add(path.join(dir, rel)); // path.join keeps a trailing '/' for dirs
    }
    return set;
}

/** Virtualenv / site-packages directory names skipped even outside git (third-party code). */
const VENV_DIR_RE = /^(\.?venv([-_.].*)?|site-packages)$/;

async function walkDirectory(resolvedDir, workspaceRoot, depth, state) {

    // V8 heap-aware backpressure (replaces broken Darwin os.freemem() 100ms sleep bug)
    if ((state.counters.dirCount++ & 63) === 63) {
        const heap = v8.getHeapStatistics();
        if (heap.used_heap_size / heap.heap_size_limit > V8_HEAP_RATIO_LIMIT) {
            await new Promise(r => setImmediate(r));
        }
    }

    const ignored = depth === 0 ? state.rootIgnoreList : getIgnoreList(resolvedDir);
    const ignoredSet = new Set(ignored);
    let entries;
    try {
        entries = fs.readdirSync(resolvedDir, { withFileTypes: true });
    } catch (_e) {
        return;
    }

    for (let i = 0; i < entries.length; i++) {
        const dirent = entries[i];
        const name = dirent.name;

        if (ignoredSet.has(name) && name !== '.github' && name !== '.agents') { state.skipped.sentryIgnore.push(path.relative(workspaceRoot, path.join(resolvedDir, name))); continue; }
        if (dirent.isSymbolicLink()) { state.skipped.symlinks++; continue; }

        const fullPath = path.join(resolvedDir, name);
        if (state.gitIgnored && state.gitIgnored.has(dirent.isDirectory() ? fullPath + '/' : fullPath)) { state.skipped.gitIgnored++; continue; }
        if (dirent.isDirectory()) {
            if (!state.includeIgnored && VENV_DIR_RE.test(name)) { state.skipped.dependencyDirs++; continue; }
            if (state.standardIgnoreSet.has(name)) { if (name !== '.git') state.skipped.dependencyDirs++; continue; }
            await walkDirectory(fullPath, workspaceRoot, depth + 1, state);
        } else if (dirent.isFile()) {
            await scanFile(fullPath, workspaceRoot, state);
        }
    }
}

/**
 * Scan source directory or an explicit list of target files.
 */
async function scanSource(dirOrFiles, vars = new Map(), hardcodedSecrets = [], depth = 0, root = null, counters = null, options = {}) {
    const workspaceRoot = root || (Array.isArray(dirOrFiles) ? process.cwd() : path.resolve(dirOrFiles));
    const config = loadConfig(workspaceRoot);
    const patterns = getSecretPatterns(workspaceRoot);

    if (counters) { counters.leakRuleFiles = counters.leakRuleFiles || 0; counters.leakRuleFindings = counters.leakRuleFindings || 0; }
    const state = {
        vars,
        hardcodedSecrets,
        supplyChainFindings: [],
        workflowFindings: [],
        skillFindings: [],
        patterns,
        maxFileSize: (config.thresholds && config.thresholds.maxFileSize) || AST_MAX_BYTES,
        skipped: { gitIgnored: 0, dependencyDirs: 0, symlinks: 0, binary: 0, sentryArtifacts: 0, astSkippedLarge: 0, sentryIgnore: [] },
        rootIgnoreList: getIgnoreList(workspaceRoot),
        standardIgnoreSet: new Set([
            'node_modules', 'dist', 'build', '.next', '.git', '.cache',
            'coverage', 'sandbox', 'infra', 'tests', 'out', '__pycache__', 'target', '.venv', 'venv'
        ]),
        counters: counters || { fileCount: 0, byteCount: 0, dirCount: 0, leakRuleFiles: 0, leakRuleFindings: 0 },
        fileDigests: [],
        computeDigest: Boolean(options.computeDigest),
        enableSupplyChain: options.enableSupplyChain !== false,
        enableWorkflows: options.enableWorkflows !== false,
        enableSkills: options.enableSkills !== false,
        includeIgnored: Boolean(options.includeIgnored),
        gitIgnored: null,
    };

    if (Array.isArray(dirOrFiles)) {
        for (const filePath of dirOrFiles) {
            const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(workspaceRoot, filePath);
            if (fs.existsSync(absolutePath)) {
                await scanFile(absolutePath, workspaceRoot, state);
            }
        }
    } else {
        const resolvedDir = path.resolve(dirOrFiles);
        if (!fs.existsSync(resolvedDir)) {
            throw new Error(`Target path does not exist: ${resolvedDir}`);
        }
        const st = fs.lstatSync(resolvedDir);
        if (st.isFile()) {
            await scanFile(resolvedDir, path.dirname(resolvedDir), state);
        } else {
            if (!state.includeIgnored) state.gitIgnored = getGitIgnoredPaths(resolvedDir);
            await walkDirectory(resolvedDir, workspaceRoot, depth, state);
        }
    }

    const schemaDefs = loadSchemaDefinitions(workspaceRoot, config.schema);
    const schemaViolations = [];
    const hallucinations = [];

    const SYSTEM_VARS = new Set(['LANG', 'LC_ALL', 'PATH', 'PWD', 'HOME', 'USER', 'SHELL', 'TERM', 'SHLVL', '_', 'NODE_ENV', 'CI']);
    vars.forEach((meta, v) => {
        if (SYSTEM_VARS.has(v)) return;

        if (schemaDefs[v]) {
            const rule = schemaDefs[v];
            const value = process.env[v];
            if (rule.required && !value) schemaViolations.push({ var: v, error: 'Missing Required Value', trace: meta.trace });
            if (value) {
                const minLen = rule.minLength || rule.min_length;
                const prefix = rule.prefix;
                if (minLen && value.length < minLen) schemaViolations.push({ var: v, error: `Too Short (min ${minLen})`, trace: meta.trace });
                if (prefix && !value.startsWith(prefix)) schemaViolations.push({ var: v, error: `Prefix Mismatch (expected ${prefix})`, trace: meta.trace });
                if (rule.regex && !new RegExp(rule.regex).test(value)) schemaViolations.push({ var: v, error: 'Format Mismatch', trace: meta.trace });
            }
        } else {
            hallucinations.push({ var: v, file: meta.file, line: meta.line, trace: meta.trace });
        }
    });

    // .gitleaksignore at the scan root, read as gitleaks reads it (opt out: useGitleaksIgnore: false)
    let gitleaksIgnore = null;
    if (options.useGitleaksIgnore !== false) {
        const ig = loadGitleaksIgnore(workspaceRoot);
        if (ig.file) {
            const r = applyGitleaksIgnore(hardcodedSecrets, ig);
            hardcodedSecrets.length = 0;
            hardcodedSecrets.push(...r.kept);
            gitleaksIgnore = { file: path.relative(workspaceRoot, ig.file) || '.gitleaksignore', entries: ig.entries.size, invalid: ig.invalid.length, ignored: r.ignored };
        }
    }

    return {
        vars,
        hardcodedSecrets,
        schemaViolations,
        hallucinations,
        supplyChainFindings: state.supplyChainFindings,
        workflowFindings: state.workflowFindings,
        skillFindings: state.skillFindings,
        stats: {
            filesScanned: state.counters.fileCount,
            bytesScanned: state.counters.byteCount,
            directoriesVisited: state.counters.dirCount,
            leakRules: {
                engine: leakRules.ENGINE,
                rules: leakRules.rulePack().ruleCount,
                upstream: `${leakRules.rulePack().upstream.project} ${leakRules.rulePack().upstream.tag}`,
                filesRead: state.counters.leakRuleFiles,
                findingsAdded: state.counters.leakRuleFindings,
            },
            skipped: state.skipped,
            gitleaksIgnore,
            schemaKeys: Object.keys(schemaDefs).length,
            contentMerkleSha256: state.computeDigest
                ? crypto.createHash('sha256').update(state.fileDigests.slice().sort().join('\n')).digest('hex')
                : undefined,
        }
    };
}

module.exports = { scanSource, SECRET_PATTERNS: getSecretPatterns(), deepAudit, scanPolyglotText };

// Fail-closed standalone CLI entrypoint if invoked directly (`node src/scanner.cjs ...`)
if (require.main === module) {
    const cliEntry = path.resolve(__dirname, '../../../bin/xoras-sentry.cjs');
    if (fs.existsSync(cliEntry)) {
        require(cliEntry);
    } else {
        const fallbackCli = path.resolve(__dirname, '../../cli/bin/cli.cjs');
        require(fallbackCli);
    }
}
