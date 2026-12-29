'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Plain-code system & project scan (zero external dependencies, zero network calls).
 * Modeled after Lampwise's onboarding architecture: detect host + project surface,
 * then lay out every packaging/security option and tailored recommendations.
 */
function scanSystem(targetDir) {
    const absDir = path.resolve(targetDir || '.');
    const totalMemGb = Number((os.totalmem() / (1024 ** 3)).toFixed(1));
    const freeMemGb = Number((os.freemem() / (1024 ** 3)).toFixed(1));
    const cpus = os.cpus() || [];
    let freeDiskGb = null;
    try {
        if (typeof fs.statfsSync === 'function') {
            const st = fs.statfsSync(absDir);
            freeDiskGb = Number(((st.bavail * st.bsize) / (1024 ** 3)).toFixed(1));
        }
    } catch (_) {
        freeDiskGb = null;
    }

    const exists = (rel) => fs.existsSync(path.join(absDir, rel));
    const workflowsDir = path.join(absDir, '.github', 'workflows');
    let workflowCount = 0;
    if (fs.existsSync(workflowsDir)) {
        try {
            workflowCount = fs.readdirSync(workflowsDir).filter((f) => /\.ya?ml$/i.test(f)).length;
        } catch (_) {
            workflowCount = 0;
        }
    }

    const hasPackageJson = exists('package.json');
    const hasPyproject = exists('pyproject.toml') || exists('requirements.txt');
    const hasNextApp = exists('next.config.ts') || exists('next.config.js') || exists('next.config.mjs') || exists('apps/web/package.json');
    const hasGit = exists('.git');
    const hasSentrySchema = exists('.sentry-schema.json');
    const hasSkillMd = exists('SKILL.md') || exists('.agents/skills');

    return {
        host: {
            platform: process.platform,
            arch: process.arch,
            nodeVersion: process.version,
            cpuCount: cpus.length,
            totalMemGb,
            freeMemGb,
            freeDiskGb,
        },
        project: {
            targetDir: absDir,
            hasGit,
            hasPackageJson,
            hasPyproject,
            hasNextApp,
            workflowCount,
            hasSentrySchema,
            hasSkillMd,
        },
    };
}

function buildRecommendations(scan) {
    const { host, project } = scan;
    const isMac = host.platform === 'darwin';
    const isLowDisk = host.freeDiskGb !== null && host.freeDiskGb < 10;

    const options = [
        {
            id: 'cli_instant',
            name: '1. Instant CLI Gate (Zero-Install)',
            command: `npx xoras-sentry "${project.targetDir}" --secrets-only`,
            audience: 'Developers in Terminal',
            recommended: true,
            fitReason: `Ready immediately on Node ${host.nodeVersion} with 0 runtime dependencies and zero background services.`,
        },
        {
            id: 'pre_commit_hook',
            name: '2. Local Git Pre-Commit Hook',
            command: `npx xoras-sentry . --delta --secrets-only`,
            audience: 'Every local commit before push',
            recommended: project.hasGit,
            fitReason: project.hasGit
                ? 'Git repository detected (.git/) — blocks leaked keys or .env mistakes before they ever enter commit history.'
                : 'Available once this folder is initialized with git init.',
        },
        {
            id: 'github_action_ci',
            name: '3. GitHub Actions CI Gate (40-Char SHA Pinned)',
            command: 'uses: aoxendine3/xoras-sentry@<40-char-sha>',
            audience: 'Teams & Pull Requests on GitHub',
            recommended: project.workflowCount > 0,
            fitReason: project.workflowCount > 0
                ? `${project.workflowCount} GitHub workflow(s) detected — enforces NIST SSDF 40-char SHA pinning and PR boundary checks automatically.`
                : 'Add .github/workflows/sentry.yml when pushing to GitHub to enforce PR gates automatically.',
        },
        {
            id: 'ast_nextjs_boundary',
            name: '4. JS/TS AST Client-Boundary Shield (.sentry-schema.json)',
            command: 'npx xoras-sentry .',
            audience: 'Next.js / React / TypeScript Apps',
            recommended: project.hasNextApp || project.hasPackageJson,
            fitReason: project.hasNextApp
                ? 'Next.js app detected — guards "use client" components against accidental process.env secret leaks.'
                : project.hasPackageJson
                    ? 'Node/JS project detected — checks package.json install scripts and JS/TS AST boundaries.'
                    : 'Applies whenever JS/TS frontend files are added.',
        },
        {
            id: 'sovereign_python_stack',
            name: '5. Full Sovereign AI Stack (+ xoras-agent-framework & Chronos)',
            command: 'pip install xoras-agent-framework chronos-swarm-debugger',
            audience: 'Multi-Agent Python Systems',
            recommended: project.hasPyproject || project.hasSkillMd,
            fitReason: (project.hasPyproject || project.hasSkillMd)
                ? 'Python / SKILL.md surface detected — pairs xoras-sentry perimeter checks with ContextLineageDAGEngine (Socket 95) and offline Chronos trace debugging.'
                : 'Optional pairing when adding Python multi-agent pipelines.',
        },
        {
            id: 'desktop_launcher',
            name: '6. Non-Developer Clickable Launcher (.app / Single-File HTML)',
            command: isMac ? 'Drop-folder Mac .app wrapper + --html report' : 'Single-file --html browser report',
            audience: 'Non-technical users (zero terminal typing)',
            recommended: isMac,
            fitReason: isMac
                ? 'macOS detected — ideal candidate for a double-click Mac .app wrapper that opens the HTML security report automatically.'
                : 'Use --html to generate a clickable browser report for non-terminal reviewers.',
        },
        {
            id: 'ide_marketplace',
            name: '7. IDE Extension (.vsix for VS Code / Cursor)',
            command: 'Package scanner.cjs into a .vsix extension',
            audience: 'Real-time inline editor warnings',
            recommended: false,
            fitReason: 'Best distribution channel for developer discovery alongside npm and Socket.dev.',
        },
    ];

    const warnings = [];
    if (isLowDisk) {
        warnings.push(`Low free disk space (${host.freeDiskGb} GB available): keep scans local and avoid heavy container images until space is freed.`);
    }
    if (!project.hasSentrySchema && (project.hasNextApp || project.hasPackageJson)) {
        warnings.push('No .sentry-schema.json found yet: create one to pin public vs. server-only environment keys explicitly.');
    }

    const tier = host.totalMemGb >= 32
        ? 'Large (32+ GB RAM: full local AST + multi-repo sweeps + local LLM pairing)'
        : host.totalMemGb >= 16
            ? 'Standard (16+ GB RAM: full AST, CI, and local multi-agent stack)'
            : 'Compact (<16 GB RAM: zero-dep CLI + GitHub Action)';

    return { scan, tier, warnings, options };
}

function formatOnboarding(plan) {
    const { scan, tier, warnings, options } = plan;
    const { host, project } = scan;
    const lines = [
        'XORAS SENTRY // SYSTEM SCAN & PACKAGING ONBOARDING',
        `Host    : ${host.platform} (${host.arch}) | Node ${host.nodeVersion} | ${host.cpuCount} CPUs | ${host.totalMemGb} GB RAM (${host.freeDiskGb ?? '?'} GB disk free)`,
        `Tier    : ${tier}`,
        `Project : ${project.targetDir}`,
        `Detected: git=${project.hasGit} pkg=${project.hasPackageJson} py=${project.hasPyproject} next=${project.hasNextApp} workflows=${project.workflowCount} skills=${project.hasSkillMd}`,
        '',
        'AVAILABLE PACKAGING & SECURITY OPTIONS:',
    ];
    for (const opt of options) {
        const badge = opt.recommended ? '[RECOMMENDED]' : '[OPTIONAL]   ';
        lines.push(`  ${badge} ${opt.name}`);
        lines.push(`               Fit     : ${opt.fitReason}`);
        lines.push(`               Run/Use : ${opt.command}`);
    }
    if (warnings.length) {
        lines.push('');
        lines.push('ADVISORIES:');
        for (const w of warnings) lines.push(`  ! ${w}`);
    }
    return lines.join('\n');
}

module.exports = { scanSystem, buildRecommendations, formatOnboarding };
