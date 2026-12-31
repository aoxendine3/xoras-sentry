'use strict';
/**
 * Xoras Sentry app: what this computer has, and which setup options fit it.
 * Reads only. Never sends anything anywhere.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const { platformLabel } = require('./platform.cjs');

// Apps opened from Finder get a bare PATH; look where the common tools live too.
const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
function toolEnv() {
    if (process.platform === 'win32') return { ...process.env };
    const parts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const p of EXTRA_PATH) if (!parts.includes(p)) parts.push(p);
    return { ...process.env, PATH: parts.join(path.delimiter) };
}

function run(cmd, args, opts = {}) {
    try {
        return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: opts.timeout || 8000, env: toolEnv(), cwd: opts.cwd }).trim();
    } catch (_e) {
        return null;
    }
}

function runAsync(cmd, args, opts = {}) {
    return new Promise((resolve) => {
        execFile(cmd, args, { encoding: 'utf8', timeout: opts.timeout || 8000, env: toolEnv(), cwd: opts.cwd }, (err, out) => resolve(err ? null : String(out).trim()));
    });
}

function which(cmd) {
    if (process.platform === 'win32') return firstLine(run('where.exe', [cmd]));
    return firstLine(run(process.platform === 'darwin' ? '/usr/bin/which' : 'which', [cmd]));
}

function firstLine(s) { return s ? s.split(/\r?\n/)[0] : null; }

/** The PATH a new Terminal window gets (login zsh on macOS, process PATH elsewhere). */
function loginPath() {
    if (process.platform === 'darwin') {
        const out = run('/bin/zsh', ['-lc', 'printf %s "$PATH"'], { timeout: 6000 });
        return out ? out.split(':').filter(Boolean) : (process.env.PATH || '').split(':');
    }
    return (process.env.PATH || '').split(path.delimiter).filter(Boolean);
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'Library', '.Trash', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next', 'target', 'Pods', '.cache']);

/** Every git repository under the usual project folders (four levels deep), without reading file contents. */
function findRepos(home, roots) {
    const found = [];
    const seen = new Set();
    function walk(dir, depth) {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
        if (entries.some((e) => e.name === '.git')) {
            const real = safeReal(dir);
            if (real && !seen.has(real)) { seen.add(real); found.push(dir); }
            return; // a repo's own sub-folders are covered by scanning the repo
        }
        if (depth === 0) return;
        for (const e of entries) {
            if (!e.isDirectory() || e.isSymbolicLink() || SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
            walk(path.join(dir, e.name), depth - 1);
        }
    }
    for (const r of roots) walk(path.join(home, r), 4);
    return found.sort();
}

function safeReal(p) { try { return fs.realpathSync(p); } catch (_e) { return null; } }

/** Desktop and Documents are synced by iCloud when they live under CloudDocs. */
function icloudSync(home) {
    const cloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
    const synced = (name) => {
        try { return fs.existsSync(path.join(cloud, name)) && fs.statSync(path.join(cloud, name)).isDirectory(); } catch (_e) { return false; }
    };
    return { desktop: synced('Desktop'), documents: synced('Documents') };
}

async function repoInfo(repo, home, icloud) {
    const rel = path.relative(home, repo);
    const top = rel.split(path.sep)[0];
    const inICloud = (top === 'Desktop' && icloud.desktop) || (top === 'Documents' && icloud.documents);
    const [hooksPath, hookFile, remote] = await Promise.all([
        runAsync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, timeout: 6000 }),
        runAsync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: repo, timeout: 6000 }),
        runAsync('git', ['remote', 'get-url', 'origin'], { cwd: repo, timeout: 6000 }),
    ]);
    const hookAbs = hookFile ? path.resolve(repo, hookFile) : null;
    let hook = 'none';
    if (hooksPath) hook = 'managed';
    else if (hookAbs && fs.existsSync(hookAbs)) {
        let text = '';
        try { text = fs.readFileSync(hookAbs, 'utf8'); } catch (_e) { /* unreadable */ }
        hook = text.includes('xoras-sentry-hook') ? 'sentry' : 'other';
    }
    const gh = remote && remote.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
    const wf = path.join(repo, '.github', 'workflows');
    let workflow = false;
    try {
        workflow = fs.readdirSync(wf).some((f) => /\.ya?ml$/.test(f) && /xoras-sentry|secret-sentry/.test(fs.readFileSync(path.join(wf, f), 'utf8')));
    } catch (_e) { /* no workflows folder */ }
    return {
        path: repo,
        name: path.basename(repo),
        where: path.dirname(rel) === '.' ? '~' : `~/${path.dirname(rel)}`,
        inICloud,
        hook,
        hooksManager: hooksPath || null,
        github: gh ? `${gh[1]}/${gh[2]}` : null,
        sentryWorkflow: workflow,
    };
}

function diskFreeGb(dir) {
    try {
        const s = fs.statfsSync(dir);
        return Math.round((s.bavail * s.bsize) / 1e9 * 10) / 10;
    } catch (_e) { return null; }
}

/** VS Code or a VS Code-style editor, with the command that installs extensions into it. */
function findEditor(home) {
    const apps = [
        ['Visual Studio Code', 'code'], ['Cursor', 'cursor'], ['VSCodium', 'codium'], ['Windsurf', 'windsurf'],
    ];
    if (process.platform === 'darwin') {
        for (const [name, cli] of apps) {
            for (const dir of ['/Applications', path.join(home, 'Applications')]) {
                const app = path.join(dir, `${name}.app`);
                const bin = path.join(app, 'Contents', 'Resources', 'app', 'bin', cli);
                if (fs.existsSync(app)) return { name, path: app, cli: fs.existsSync(bin) ? bin : null };
            }
        }
        return null;
    }
    for (const [name, cli] of apps) {
        const found = which(cli);
        if (found) return { name, path: found, cli: found };
    }
    return null;
}

/** The newest python3 this computer has, and whether it is new enough for the agent framework (3.11+). */
function pythonInfo(lp) {
    const seen = new Set();
    let best = null;
    const candidates = [...lp.map((d) => path.join(d, 'python3')), '/opt/homebrew/bin/python3', '/usr/local/bin/python3',
        '/Library/Frameworks/Python.framework/Versions/Current/bin/python3', '/usr/bin/python3'];
    for (const bin of candidates) {
        let real;
        try { real = fs.realpathSync(bin); } catch (_e) { continue; }
        if (seen.has(real)) continue;
        seen.add(real);
        // Apple's /usr/bin/python3 is a stub until its developer tools are installed; ask only when they are.
        if (bin === '/usr/bin/python3' && !fs.existsSync('/Library/Developer/CommandLineTools/usr/bin/python3') && !run('/usr/bin/xcode-select', ['-p'])) continue;
        const v = run(bin, ['-c', 'import sys;print("%d.%d.%d"%sys.version_info[:3])'], { timeout: 8000 });
        if (!v) continue;
        const n = v.split('.').map(Number);
        if (!best || n[0] * 1000 + n[1] > best.n[0] * 1000 + best.n[1]) best = { path: bin, version: v, n };
    }
    if (!best) return { installed: false };
    return { installed: true, path: best.path, version: best.version, fitsAgents: best.n[0] > 3 || (best.n[0] === 3 && best.n[1] >= 11) };
}

async function detect(opts = {}) {
    const home = opts.home || os.homedir();
    const roots = opts.roots || ['Developer', 'Projects', 'Code', 'code', 'src', 'GitHub', 'repos', 'Desktop', 'Documents'];
    const icloud = icloudSync(home);
    const hide = new Set(opts.hide || []); // development only: act as if these commands were missing
    const lp = loginPath();
    const localBin = path.join(home, '.local', 'bin');
    const gitV = run('git', ['--version']);
    const ghPath = hide.has('gh') ? null : which('gh');
    const ghStatus = ghPath ? run('gh', ['auth', 'status'], { timeout: 8000 }) : null;
    const editor = findEditor(home);
    const repos = gitV ? await Promise.all(findRepos(home, roots).map((r) => repoInfo(r, home, icloud))) : [];
    const existingCli = hide.has('xoras-sentry') ? null : loginPathFind(lp, 'xoras-sentry');
    return {
        checkedAt: new Date().toISOString(),
        system: {
            os: platformLabel(),
            version: process.platform === 'darwin' ? run('sw_vers', ['-productVersion']) : os.release(),
            chip: process.platform === 'darwin'
                ? (firstLine(run('sysctl', ['-n', 'machdep.cpu.brand_string'])) || os.arch())
                : ((os.cpus()[0] && os.cpus()[0].model) || os.arch()),
            arch: os.arch(),
            memoryGb: Math.round(os.totalmem() / 2 ** 30),
            diskFreeGb: diskFreeGb(home),
        },
        tools: {
            git: { installed: !!gitV, version: gitV ? gitV.replace(/^git version /, '') : null },
            node: { installed: !!which('node'), version: run('node', ['-v']) },
            npm: { installed: !!which('npm'), version: which('npm') ? run('npm', ['-v'], { timeout: 10000 }) : null },
            python: pythonInfo(lp),
            homebrew: { installed: !!which('brew') },
            gh: { installed: !!ghPath, path: ghPath, version: ghPath ? ((run('gh', ['--version']) || '').match(/(\d+\.\d+\.\d+)/) || [])[1] || null : null, signedIn: !!(ghStatus && /Logged in/.test(ghStatus)) },
            editor: editor ? { installed: true, ...editor } : { installed: false },
        },
        terminal: {
            localBin,
            localBinOnPath: lp.includes(localBin),
            existingCli,
            loginPath: lp,
        },
        icloud,
        repos,
        extension: opts.extension || null,
    };
}

function loginPathFind(lp, name) {
    for (const d of lp) {
        const p = path.join(d, name);
        try { if (fs.existsSync(p)) return p; } catch (_e) { /* skip */ }
    }
    return null;
}

/**
 * The options, in the order they are offered, each with whether it fits this computer,
 * whether we recommend it, and why, in plain words.
 */
function plan(d) {
    const repos = d.repos;
    const hookable = repos.filter((r) => r.hook === 'none');
    const ghRepos = repos.filter((r) => r.github && !r.sentryWorkflow);
    const icloudRepos = repos.filter((r) => r.inICloud);
    const options = [
        {
            id: 'scan',
            title: 'Scan my projects now',
            what: 'Reads every file in the projects you pick and lists any passwords, keys or tokens left in them. Nothing is changed or uploaded.',
            fits: true,
            recommended: true,
            why: repos.length ? `We found ${repos.length} project${repos.length === 1 ? '' : 's'} on this computer.` : 'Pick any folder to scan.',
        },
        {
            id: 'history',
            title: 'Also check their full history',
            what: 'Looks through every past commit on every branch, because a key deleted from the code is still in its history.',
            fits: d.tools.git.installed,
            recommended: d.tools.git.installed && repos.length > 0,
            why: d.tools.git.installed ? 'Your projects use git, so old commits can still hold keys.' : 'This needs git, which is not on this computer.',
        },
        {
            id: 'hooks',
            title: 'Stop new keys before they are committed',
            what: 'Adds a small check to each project you pick that runs when you commit. If it finds a key, the commit stops and tells you where. You can remove it any time.',
            fits: hookable.length > 0,
            recommended: hookable.length > 0,
            why: hookable.length
                ? `${hookable.length} project${hookable.length === 1 ? ' has' : 's have'} no commit check yet.`
                : repos.length ? 'Every project already has a commit check; we will not replace one.' : 'No git projects were found.',
            repos: hookable.map((r) => r.path),
        },
        {
            id: 'github',
            title: 'Check every push on GitHub',
            what: 'Adds a workflow file to each project you pick, so GitHub scans every push and pull request. The file is added to your folder for you to review and commit; nothing is pushed.',
            fits: d.tools.git.installed && ghRepos.length > 0,
            recommended: ghRepos.length > 0,
            why: ghRepos.length ? `${ghRepos.length} project${ghRepos.length === 1 ? ' is' : 's are'} on GitHub without a Sentry check.` : 'No projects on GitHub need one.',
            repos: ghRepos.map((r) => r.path),
        },
        {
            id: 'editor',
            title: `Show findings in ${d.tools.editor.installed ? d.tools.editor.name : 'VS Code'}`,
            what: 'Adds the Xoras Sentry extension to your editor. It underlines keys and passwords as you type, and never shows or sends their values. You can remove it from the app or the editor any time.',
            fits: !!(d.tools.editor.installed && d.tools.editor.cli && d.extension),
            recommended: !!(d.tools.editor.installed && d.tools.editor.cli && d.extension),
            why: !d.tools.editor.installed ? 'No VS Code-style editor is on this computer.'
                : !d.tools.editor.cli ? `We could not find ${d.tools.editor.name}’s command for adding extensions.`
                    : !d.extension ? 'This build of the app does not carry the extension.'
                        : `${d.tools.editor.name} is on this computer.`,
        },
    ];
    const notes = [];
    if (icloudRepos.length) {
        notes.push({
            kind: 'warning',
            text: `${icloudRepos.length} of your projects ${icloudRepos.length === 1 ? 'is' : 'are'} in ${[...new Set(icloudRepos.map((r) => r.where.split('/')[1]))].join(' and ')}, which iCloud syncs. iCloud can move their files off this Mac when space is low, and git then slows down or fails. We recommend keeping projects in your Developer folder (~/Developer). Sentry will not move anything for you.`,
            repos: icloudRepos.map((r) => r.path),
        });
    }
    if (d.system.diskFreeGb != null && d.system.diskFreeGb < 5) {
        notes.push({ kind: 'warning', text: `Only ${d.system.diskFreeGb} GB is free. Scans need very little, but git and iCloud work better with more room.` });
    }
    return { options, notes };
}

module.exports = { detect, plan, findRepos, repoInfo, toolEnv, run };
