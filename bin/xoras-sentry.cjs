#!/usr/bin/env node
/**
 * XORAS SENTRY v2.0.0 — Self-Contained Sovereign CLI
 * Zero external runtime dependencies. Fail-closed on missing paths, tampered receipts, or findings.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const { scanSource, SECRET_PATTERNS } = require('../packages/core/src/scanner.cjs');
const { generateHtmlReport } = require('../packages/cli/lib/reporter.cjs');
const { auditHistory } = require('../packages/cli/lib/history.cjs');
const { scanSystem, buildRecommendations, formatOnboarding } = require('../packages/core/src/onboard.cjs');

const VERSION = '2.1.0';

const colors = {
    reset: '\x1b[0m',
    bright: '\x1b[1m',
    red: '\x1b[31m',
    yellow: '\x1b[33m',
    green: '\x1b[32m',
    cyan: '\x1b[36m',
    dim: '\x1b[2m',
};

function getGitDeltaFiles(targetDir) {
    try {
        let stdout = execSync('git diff --name-only --cached --diff-filter=d', {
            cwd: targetDir,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe']
        }).trim();

        if (!stdout) {
            stdout = execSync('git diff --name-only HEAD --diff-filter=d', {
                cwd: targetDir,
                encoding: 'utf8',
                stdio: ['pipe', 'pipe', 'pipe']
            }).trim();
        }

        if (!stdout) return { files: [], error: false };

        const files = stdout
            .split('\n')
            .map(f => f.trim())
            .filter(Boolean)
            .map(f => path.resolve(targetDir, f));

        return { files, error: false };
    } catch (e) {
        return { files: [], error: true, message: e.message };
    }
}

function canonicalPayloadDigest(reportPayload) {
    const deterministic = JSON.stringify({
        version: VERSION,
        high: reportPayload.summary.high,
        medium: reportPayload.summary.medium,
        low: reportPayload.summary.low,
        supplyChain: reportPayload.summary.supplyChain,
        workflows: reportPayload.summary.workflows,
        skills: reportPayload.summary.skills,
        filesScanned: reportPayload.stats.filesScanned,
        bytesScanned: reportPayload.stats.bytesScanned,
        contentMerkleSha256: reportPayload.stats.contentMerkleSha256 || '',
        findingsHash: crypto.createHash('sha256').update(JSON.stringify(reportPayload.findings)).digest('hex'),
    });
    return crypto.createHash('sha256').update(deterministic).digest('hex');
}

function signScanReceipt(targetDir, reportPayload) {
    const signingKey = process.env.XORAS_SENTRY_SIGNING_KEY || process.env.XORAS_PRINCIPAL_SECRET;
    if (!signingKey || signingKey.length < 16) {
        throw new Error('FAIL-CLOSED: --sign / --verify requires XORAS_SENTRY_SIGNING_KEY (min 16 chars) in environment.');
    }
    const merkleRoot = canonicalPayloadDigest(reportPayload);
    const signature = crypto.createHmac('sha256', signingKey).update(merkleRoot).digest('hex');
    const receipt = {
        schema: 'xoras.sentry.receipt.v2',
        version: VERSION,
        timestamp_utc: new Date().toISOString(),
        merkle_root_sha256: merkleRoot,
        hmac_sha256: signature,
        summary: reportPayload.summary,
        stats: reportPayload.stats,
    };
    const receiptPath = path.join(targetDir, '.xoras-sentry-receipt.json');
    // Never follow a link planted at the receipt path: O_NOFOLLOW makes the open
    // fail (ELOOP) instead of writing through it to some other file.
    const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW } = fs.constants;
    let fd;
    try {
        fd = fs.openSync(receiptPath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o644);
    } catch (e) {
        if (e.code === 'ELOOP') throw new Error(`FAIL-CLOSED: ${receiptPath} is a symbolic link; refusing to write the receipt through it.`);
        throw e;
    }
    try { fs.writeSync(fd, JSON.stringify(receipt, null, 2) + '\n'); } finally { fs.closeSync(fd); }
    return receiptPath;
}

function verifyScanReceipt(targetDir, reportPayload) {
    const signingKey = process.env.XORAS_SENTRY_SIGNING_KEY || process.env.XORAS_PRINCIPAL_SECRET;
    if (!signingKey || signingKey.length < 16) {
        throw new Error('FAIL-CLOSED: --verify requires XORAS_SENTRY_SIGNING_KEY (min 16 chars) in environment.');
    }
    const receiptPath = path.join(targetDir, '.xoras-sentry-receipt.json');
    if (!fs.existsSync(receiptPath)) {
        throw new Error(`FAIL-CLOSED: Signed receipt not found at ${receiptPath}`);
    }
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    const currentMerkle = canonicalPayloadDigest(reportPayload);
    const expectedHmac = crypto.createHmac('sha256', signingKey).update(String(receipt.merkle_root_sha256 || '')).digest('hex');

    const sigBufA = Buffer.from(String(receipt.hmac_sha256 || ''), 'utf8');
    const sigBufB = Buffer.from(expectedHmac, 'utf8');
    const sigValid = sigBufA.length === sigBufB.length && crypto.timingSafeEqual(sigBufA, sigBufB);
    if (!sigValid) {
        throw new Error('FAIL-CLOSED: Receipt HMAC signature invalid (tampering detected).');
    }
    if (receipt.merkle_root_sha256 !== currentMerkle) {
        throw new Error(`FAIL-CLOSED: Workspace state drifted from sealed Merkle root (expected ${receipt.merkle_root_sha256}, actual ${currentMerkle}).`);
    }
    return receipt;
}

async function runCli(argv = process.argv.slice(2)) {
    const flags = argv.filter(a => a.startsWith('-'));
    const nonFlags = argv.filter(a => !a.startsWith('-'));

    if (flags.includes('--version') || flags.includes('-v')) {
        console.log(`xoras-sentry v${VERSION}`);
        process.exit(0);
    }

    if (flags.includes('--help') || flags.includes('-h')) {
        console.log(`
${colors.bright}XORAS SENTRY // v${VERSION} — Self-Contained Polyglot & Supply-Chain Security Gate${colors.reset}

${colors.bright}Usage:${colors.reset} xoras-sentry [target_dir_or_file] [flags]

${colors.bright}Flags:${colors.reset}
  --json              Emit machine-verifiable JSON report with AST, supply-chain & workflow findings.
  --html              Generate XSS-hardened standalone HTML report.
  --delta             Scan only staged/modified files in current git changeset (fail-closed outside git).
  --history           Audit every commit on every branch and tag for leaked credentials.
  --no-gitleaksignore Report findings listed in .gitleaksignore too (by default they are skipped, and counted).
  --allow-icloud      With --history: scan even when iCloud holds some of the repo's git files (git waits for them to download).
  --secrets-only      Suppress undocumented process.env advisory checks (enforce high/critical gates only).
  --no-supply-chain   Skip package.json / .npmrc supply-chain behavioral checks.
  --no-workflows      Skip .github/workflows SHA-pinning & script-injection checks.
  --no-skills         Skip SKILL.md YAML frontmatter & dead-reference checks.
  --sign              Seal cryptographic HMAC-SHA256 Merkle receipt (.xoras-sentry-receipt.json).
  --verify            Verify workspace state & signature against sealed .xoras-sentry-receipt.json.
  --include-ignored   Also scan git-ignored files and virtualenv/site-packages dirs (skipped by default).
  --onboard           Scan host + project and recommend packaging & security options.
  --warn-only         Report findings without returning non-zero exit code.
  --version, -v       Print version and exit.
  --help, -h          Print help and exit.
`);
        process.exit(0);
    }

    const rawTarget = nonFlags[0] || '.';
    const targetDir = path.resolve(rawTarget);
    const isWarnOnly = flags.includes('--warn-only');
    const isDelta = flags.includes('--delta');
    const isSign = flags.includes('--sign');
    const isVerify = flags.includes('--verify');
    const isJson = flags.includes('--json');
    const isHistory = flags.includes('--history');
    const isZoom = flags.includes('--zoom');
    const isHtml = flags.includes('--html');
    const isOnboard = flags.includes('--onboard');
    const secretsOnly = flags.includes('--secrets-only');

    if (isOnboard) {
        const plan = buildRecommendations(scanSystem(targetDir));
        console.log(isJson ? JSON.stringify(plan, null, 2) : `\n${formatOnboarding(plan)}\n`);
        process.exit(0);
    }

    if (!fs.existsSync(targetDir)) {
        console.error(`${colors.red}${colors.bright}[FAIL-CLOSED] Target path does not exist: ${targetDir}${colors.reset}`);
        process.exit(1);
    }

    const targetStat = fs.lstatSync(targetDir);
    const baseDir = targetStat.isDirectory() ? targetDir : path.dirname(targetDir);

    if (!isJson) {
        console.log(`\n${colors.bright}XORAS SENTRY // v${VERSION}${colors.reset}`);
        console.log(`${colors.dim}Target: ${targetDir}${colors.reset}`);
        if (isDelta) console.log(`${colors.cyan}Mode: Changeset-Scoped Scan Active (--delta)${colors.reset}`);
        console.log('');
    }

    let scanTarget = targetDir;
    if (isDelta) {
        const deltaResult = getGitDeltaFiles(baseDir);
        if (deltaResult.error) {
            console.error(`${colors.red}${colors.bright}[FAIL-CLOSED] Git error under --delta: ${deltaResult.message}${colors.reset}`);
            process.exit(isWarnOnly ? 0 : 1);
        }
        if (deltaResult.files.length > 0) {
            scanTarget = deltaResult.files;
            if (!isJson) console.log(`${colors.dim}Scanning ${deltaResult.files.length} modified delta file(s)...${colors.reset}\n`);
        } else {
            if (!isJson) console.log(`${colors.green}Git Delta: No staged or modified files found.${colors.reset}\n`);
            process.exit(0);
        }
    }

    const scanRes = await scanSource(scanTarget, new Map(), [], 0, baseDir, null, {
        enableSupplyChain: !flags.includes('--no-supply-chain'),
        enableWorkflows: !flags.includes('--no-workflows'),
        enableSkills: !flags.includes('--no-skills'),
        computeDigest: Boolean(isSign || isVerify),
        includeIgnored: flags.includes('--include-ignored'),
        useGitleaksIgnore: !flags.includes('--no-gitleaksignore'),
    });

    let {
        hardcodedSecrets,
        schemaViolations,
        hallucinations,
        supplyChainFindings,
        workflowFindings,
        skillFindings,
        stats
    } = scanRes;

    if (secretsOnly) {
        hallucinations = [];
    }

    if (isHistory && typeof scanTarget === 'string' && targetStat.isDirectory()) {
        if (!isJson) console.log(`${colors.dim}Auditing Git History (L4)...${colors.reset}`);
        const historyLeaks = await auditHistory(scanTarget, SECRET_PATTERNS, { useGitleaksIgnore: !flags.includes('--no-gitleaksignore'), allowIcloud: flags.includes('--allow-icloud') });
        if (historyLeaks.gitError) {
            console.error(`${colors.red}${colors.bright}[FAIL-CLOSED] History audit could not read git history: ${historyLeaks.gitError}${colors.reset}`);
            if (!isWarnOnly) process.exit(1);
        }
        if (!isJson) console.log(`${colors.dim}History: ${historyLeaks.commitsTotal || 0} commit(s) on every branch and tag; ${historyLeaks.commitsScanned || 0} change files, ${historyLeaks.hunksScanned || 0} change hunk(s) read.${colors.reset}`);
        hardcodedSecrets.push(...historyLeaks);
        if (historyLeaks.gitleaksIgnore) stats.historyGitleaksIgnore = historyLeaks.gitleaksIgnore;
    }

    if (!isJson) {
        for (const [where, ig] of [['tree', stats.gitleaksIgnore], ['history', stats.historyGitleaksIgnore]]) {
            if (!ig) continue;
            const n = ig.ignored.length;
            console.log(`${colors.yellow}.gitleaksignore: ${n} finding(s) skipped in the ${where} scan (${ig.entries} entr${ig.entries === 1 ? 'y' : 'ies'}${ig.invalid ? `, ${ig.invalid} invalid` : ''}). Use --no-gitleaksignore to see them.${colors.reset}`);
            for (const x of ig.ignored) console.log(`${colors.dim}  skipped ${x.commit ? x.commit + ' ' : ''}${x.file}:${x.line} ${x.type}${colors.reset}`);
        }
    }

    if (isZoom) {
        hardcodedSecrets = hardcodedSecrets.filter(s =>
            (s.engine === 'gitleaks-rules' && !s.type.includes('generic')) ||
            ['AWS', 'Stripe', 'OpenAI', 'Anthropic', 'GitHub_PAT', 'Google', 'PEM_Private_Key', 'Database_URI_Credentials', 'CLIENT_BOUNDARY_LEAK', 'MALWARE_HEURISTIC'].some(t => s.type.includes(t))
        );
    }

    // Naming a setting that is not in .sentry-schema.json fails the scan only where there is such a file.
    const blockingVars = stats.schemaKeys ? hallucinations.length : 0;
    const blockingFindingsCount =
        hardcodedSecrets.length +
        schemaViolations.length +
        blockingVars +
        supplyChainFindings.length +
        workflowFindings.length +
        skillFindings.length;

    const resultStatus = blockingFindingsCount > 0 ? (isWarnOnly ? 'WARNING' : 'FAILED') : 'PASSED';

    const reportPayload = {
        version: VERSION,
        target: targetDir,
        timestamp: Date.now(),
        deltaActive: isDelta,
        stats,
        summary: {
            high: hardcodedSecrets.length,
            medium: schemaViolations.length,
            low: hallucinations.length,
            supplyChain: supplyChainFindings.length,
            workflows: workflowFindings.length,
            skills: skillFindings.length,
            totalIssues: blockingFindingsCount,
            result: resultStatus,
        },
        findings: {
            hardcodedSecrets,
            schemaViolations,
            hallucinations,
            supplyChainFindings,
            workflowFindings,
            skillFindings,
        },
    };

    if (isSign) {
        const rp = signScanReceipt(baseDir, reportPayload);
        reportPayload.signedReceipt = rp;
        if (!isJson) console.log(`${colors.green}[ATTESTATION] Sealed Merkle receipt: ${rp}${colors.reset}`);
    }

    if (isVerify) {
        verifyScanReceipt(baseDir, reportPayload);
        if (!isJson) console.log(`${colors.green}[ATTESTATION] Verified sealed Merkle receipt: INTACT${colors.reset}`);
    }

    if (isHtml) {
        const reportPath = generateHtmlReport(baseDir, { hardcodedSecrets, schemaViolations, hallucinations }, {
            high: hardcodedSecrets.length,
            medium: schemaViolations.length,
            low: hallucinations.length,
            result: resultStatus,
        });
        if (!isJson) console.log(`${colors.green}Report generated: ${reportPath}${colors.reset}`);
    }

    if (isJson) {
        console.log(JSON.stringify(reportPayload, null, 2));
        return finish(blockingFindingsCount > 0 && !isWarnOnly ? 1 : 0);
    }

    if (hardcodedSecrets.length > 0) {
        console.log(`${colors.red}${colors.bright}HIGH: Secrets & Boundary Leaks (${hardcodedSecrets.length})${colors.reset}`);
        hardcodedSecrets.forEach(s => console.log(`  File: ${s.file}:${s.line} [${s.type}]`));
    }
    if (supplyChainFindings.length > 0) {
        console.log(`${colors.red}${colors.bright}SUPPLY-CHAIN: Package & Registry Risks (${supplyChainFindings.length})${colors.reset}`);
        supplyChainFindings.forEach(s => console.log(`  File: ${s.file}:${s.line} [${s.type}] ${s.trace}`));
    }
    if (workflowFindings.length > 0) {
        console.log(`${colors.yellow}${colors.bright}CI-WORKFLOW: GitHub Actions Governance (${workflowFindings.length})${colors.reset}`);
        workflowFindings.forEach(w => console.log(`  File: ${w.file}:${w.line} [${w.type}] ${w.trace}`));
    }
    if (skillFindings.length > 0) {
        console.log(`${colors.yellow}${colors.bright}SKILLS: SKILL.md & Stub Integrity (${skillFindings.length})${colors.reset}`);
        skillFindings.forEach(k => console.log(`  File: ${k.file}:${k.line} [${k.type}] ${k.trace}`));
    }
    if (schemaViolations.length > 0) {
        console.log(`${colors.yellow}${colors.bright}MEDIUM: Schema Mismatch (${schemaViolations.length})${colors.reset}`);
        schemaViolations.forEach(v => console.log(`  Variable: ${v.var} [${v.error}]`));
    }
    if (hallucinations.length > 0) {
        console.log(`${colors.cyan}${colors.bright}LOW: Undocumented Variables (${hallucinations.length})${colors.reset}${blockingVars ? '' : `${colors.dim} for your information, does not fail the scan${colors.reset}`}`);
        hallucinations.forEach(h => console.log(`  Variable: ${h.var} in ${h.file}:${h.line}`));
    }

    console.log(`${colors.bright}Summary:${colors.reset} FILES: ${stats.filesScanned} | HIGH: ${hardcodedSecrets.length} | SUPPLY-CHAIN: ${supplyChainFindings.length} | WORKFLOWS: ${workflowFindings.length} | SKILLS: ${skillFindings.length} | MEDIUM: ${schemaViolations.length} | LOW: ${hallucinations.length}`);

    // A scan is read-only: it never deletes or changes anything in the folder it scans.
    // (The old post-scan janitor removed `snapshot-<n>.json` files, which Sentry never writes.)

    if (blockingFindingsCount > 0 && !isWarnOnly) {
        console.log(`\n${colors.red}${colors.bright}Result: FAILED (${blockingFindingsCount} issue(s) found)${colors.reset}\n`);
        return finish(1);
    } else if (blockingFindingsCount > 0) {
        console.log(`\n${colors.yellow}${colors.bright}Result: WARNINGS_ONLY (--warn-only active)${colors.reset}\n`);
        return finish(0);
    } else {
        console.log(`\n${colors.green}${colors.bright}Result: PASSED${colors.reset}\n`);
        return finish(0);
    }
}

/** Exit once everything printed has been handed over: a plain exit cuts a long report off at 64 KB in a pipe. */
function finish(code) {
    process.exitCode = code;
    return new Promise(() => process.stdout.write('', () => process.exit(code)));
}

if (require.main === module) {
    runCli().catch(e => {
        console.error(`\n\x1b[31m\x1b[1m[FAIL-CLOSED FATAL ERROR] ${e.message}\x1b[0m`);
        process.exit(1);
    });
}

module.exports = { runCli, VERSION, canonicalPayloadDigest };
