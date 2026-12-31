#!/usr/bin/env node
'use strict';
/**
 * Cross-platform MIT Standalone Packager for XORAS Sentry.
 *
 * Produces click/drop and installable bundles in dist/standalone/ (or STANDALONE_OUT):
 *   - Xoras-Sentry-<v>-macos-arm64.dmg        (copied from verified macOS SEA .dmg if present)
 *   - Xoras-Sentry-<v>-windows.zip            (click-to-launch .bat, drag-and-drop Scan-Folder-Drop.bat,
 *                                              one-click Install-Xoras-Sentry.ps1 / Uninstall-Xoras-Sentry.ps1)
 *   - Xoras-Sentry-<v>-linux.tar.gz           (launch.sh, scan-drop.sh, install-linux.sh, uninstall-linux.sh,
 *                                              XDG .desktop entry with quoted drag-and-drop %F target)
 *   - xoras-sentry-vscode-<extV>.vsix         (clean non-test release .vsix)
 *   - INSTALL-STANDALONE.md                   (plain-English click/drop & verification instructions)
 *   - MANIFEST.json                           (machine-readable artifact catalog, tags, and SHA-256 hashes)
 *   - SHA256SUMS                              (byte-verified SHA-256 sums for every artifact)
 *
 * IP BOUNDARY LAW: Bundles MIT components ONLY. Proprietary `team/` is strictly excluded.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.STANDALONE_OUT ? path.resolve(process.env.STANDALONE_OUT) : path.join(ROOT, 'dist', 'standalone');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const { VERSION: CODE_VERSION } = require(path.join(ROOT, 'bin', 'xoras-sentry.cjs'));
const VERSION = process.env.RELEASE === '1' ? CODE_VERSION : `${CODE_VERSION}-standalone`;

const EXCLUDE_NAMES = new Set([
    '.git', 'node_modules', 'dist', 'team', 'tests', 'test', 'sandbox',
    '.DS_Store', '.sentry-ignore', 'coverage', '.nyc_output',
]);

function sha256File(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function copyTree(src, dst) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (EXCLUDE_NAMES.has(entry.name)) continue;
        const s = path.join(src, entry.name);
        const d = path.join(dst, entry.name);
        if (entry.isSymbolicLink()) continue; // never copy symlinks into portable archives
        if (entry.isDirectory()) copyTree(s, d);
        else fs.copyFileSync(s, d);
    }
}

/**
 * Stages strictly MIT-licensed runtime files (zero proprietary `team/`, zero external npm deps needed
 * because Acorn is vendored inside packages/core/vendor/).
 */
function stageMitStandalone(stageDir) {
    const dirs = [
        'bin',
        'packages/core/src',
        'packages/core/vendor',
        'packages/cli/bin',
        'packages/cli/lib',
        'packaging/app',
        'lab',
        'rules',
    ];
    for (const rel of dirs) {
        const src = path.join(ROOT, rel);
        if (fs.existsSync(src)) copyTree(src, path.join(stageDir, rel));
    }
    const files = [
        'packages/core/.sentry-schema.json',
        '.sentry-schema.json',
        'LICENSE',
        'NOTICE',
        'SECURITY.md',
        'SECURITY_MODEL.md',
        'tools/leak_rules_parity/README.md',
    ];
    for (const rel of files) {
        const src = path.join(ROOT, rel);
        if (fs.existsSync(src)) {
            const dst = path.join(stageDir, rel);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
        }
    }
    const leanPkg = {
        name: pkg.name,
        version: CODE_VERSION,
        description: pkg.description,
        bin: pkg.bin,
        main: pkg.main,
        keywords: pkg.keywords || [],
        homepage: pkg.homepage,
        license: 'MIT',
        engines: pkg.engines || { node: '>=18.0.0' },
    };
    fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(leanPkg, null, 2) + '\n');
}

function writeWindowsScripts(winStage) {
    // 1. Double-click launcher — NEVER enables delayed expansion so paths with '!' are never mangled.
    const launchBat = [
        '@echo off',
        'setlocal disabledelayedexpansion',
        'cd /d "%~dp0"',
        'where node >nul 2>nul',
        'if errorlevel 1 goto :no_node',
        'if not "%~1"=="" goto :scan_drop',
        'echo [XORAS SENTRY] Starting app on this computer at 127.0.0.1...',
        'node "%~dp0packaging\\app\\main.cjs" --app --open',
        'exit /b %errorlevel%',
        '',
        ':scan_drop',
        'echo [XORAS SENTRY] Scanning dropped target...',
        'node "%~dp0packaging\\app\\drop_scan.cjs" "%~1"',
        'set "EXIT_CODE=%errorlevel%"',
        'echo.',
        'echo Scan finished with exit code %EXIT_CODE% (0 = clean, 1 = findings detected).',
        'pause',
        'exit /b %EXIT_CODE%',
        '',
        ':no_node',
        'echo [XORAS SENTRY] Node.js 18+ is required to run the portable Windows bundle.',
        'echo Download Node.js LTS from https://nodejs.org and double-click this file again.',
        'pause',
        'exit /b 1',
        '',
    ].join('\r\n');
    fs.writeFileSync(path.join(winStage, 'Launch-Xoras-Sentry.bat'), launchBat);

    // 2. Drag-and-drop folder scanner — delegates prompting and execution to Node (zero cmd.exe parsing of user input).
    const dropBat = [
        '@echo off',
        'setlocal disabledelayedexpansion',
        'cd /d "%~dp0"',
        'where node >nul 2>nul',
        'if errorlevel 1 goto :no_node',
        'if "%~1"=="" goto :interactive',
        'node "%~dp0packaging\\app\\drop_scan.cjs" "%~1" --html',
        'goto :done',
        '',
        ':interactive',
        'node "%~dp0packaging\\app\\drop_scan.cjs" --html',
        '',
        ':done',
        'set "EXIT_CODE=%errorlevel%"',
        'echo.',
        'echo [XORAS SENTRY] Audit finished with exit code %EXIT_CODE% (0 = clean, 1 = findings detected).',
        'if exist "%CD%\\audit-report.html" echo Report saved to "%CD%\\audit-report.html"',
        'pause',
        'exit /b %EXIT_CODE%',
        '',
        ':no_node',
        'echo [XORAS SENTRY] Node.js 18+ is required. Install from https://nodejs.org',
        'pause',
        'exit /b 1',
        '',
    ].join('\r\n');
    fs.writeFileSync(path.join(winStage, 'Scan-Folder-Drop.bat'), dropBat);

    // 3. One-click PowerShell installer — ReparsePoint guards, in-place re-run safety, escaped % in shim.
    const installPs1 = [
        '#Requires -Version 5.1',
        '$ErrorActionPreference = "Stop"',
        '$SourceDir = (Resolve-Path -LiteralPath (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path',
        '$InstallDir = Join-Path $env:LOCALAPPDATA "XorasSentry"',
        '$BinDir = Join-Path $InstallDir "bin-shim"',
        '',
        'function Assert-NotReparsePoint([string]$PathToCheck) {',
        '  if (Test-Path -LiteralPath $PathToCheck) {',
        '    $item = Get-Item -LiteralPath $PathToCheck -Force',
        '    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {',
        '      throw "FAIL-CLOSED: Refusing to modify symbolic link or junction at $PathToCheck"',
        '    }',
        '  }',
        '}',
        '',
        'Assert-NotReparsePoint $InstallDir',
        '$SameDir = $false',
        'if (Test-Path -LiteralPath $InstallDir) {',
        '  $ResolvedInstall = (Resolve-Path -LiteralPath $InstallDir).Path',
        '  if ($SourceDir.TrimEnd("\\") -ieq $ResolvedInstall.TrimEnd("\\")) { $SameDir = $true }',
        '}',
        '',
        'if (-not $SameDir) {',
        '  Write-Host "[XORAS SENTRY] Installing Standalone Edition to $InstallDir ..." -ForegroundColor Cyan',
        '  if (Test-Path -LiteralPath $InstallDir) { Remove-Item -LiteralPath $InstallDir -Recurse -Force }',
        '  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null',
        '  Copy-Item -Path (Join-Path $SourceDir "*") -Destination $InstallDir -Recurse -Force',
        '} else {',
        '  Write-Host "[XORAS SENTRY] Refreshing existing installation in place at $InstallDir ..." -ForegroundColor Cyan',
        '}',
        '',
        'Assert-NotReparsePoint $BinDir',
        'New-Item -ItemType Directory -Force -Path $BinDir | Out-Null',
        '$SafeInstallDir = $InstallDir.Replace("%", "%%")',
        '$CliShim = "@echo off`r`nsetlocal disabledelayedexpansion`r`nnode `"$SafeInstallDir\\bin\\xoras-sentry.cjs`" %*`r`n"',
        'Set-Content -LiteralPath (Join-Path $BinDir "xoras-sentry.cmd") -Value $CliShim -Encoding ASCII',
        '',
        '# Add bin-shim to User PATH idempotently',
        '$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")',
        'if (-not $UserPath) { $UserPath = "" }',
        '$PathParts = @($UserPath.Split(";") | Where-Object { $_ -ne "" })',
        'if ($PathParts -notcontains $BinDir) {',
        '  $NewPath = (($PathParts + $BinDir) -join ";")',
        '  [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")',
        '  Write-Host "Added $BinDir to your User PATH (open a new terminal to run \'xoras-sentry\')." -ForegroundColor Green',
        '}',
        '',
        '# Create Desktop and Start Menu shortcuts (Click to launch + Drop folder to scan)',
        '$WshShell = New-Object -ComObject WScript.Shell',
        '$Desktop = [Environment]::GetFolderPath("Desktop")',
        '$StartMenu = Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs"',
        'foreach ($TargetFolder in @($Desktop, $StartMenu)) {',
        '  if (Test-Path -LiteralPath $TargetFolder) {',
        '    $Lnk1Path = Join-Path $TargetFolder "Xoras Sentry.lnk"',
        '    Assert-NotReparsePoint $Lnk1Path',
        '    $Lnk1 = $WshShell.CreateShortcut($Lnk1Path)',
        '    $Lnk1.TargetPath = Join-Path $InstallDir "Launch-Xoras-Sentry.bat"',
        '    $Lnk1.WorkingDirectory = $InstallDir',
        '    $Lnk1.Description = "Launch Xoras Sentry Standalone (Local-First Security Gate)"',
        '    $Lnk1.Save()',
        '',
        '    $Lnk2Path = Join-Path $TargetFolder "Xoras Sentry - Drop Folder to Scan.lnk"',
        '    Assert-NotReparsePoint $Lnk2Path',
        '    $Lnk2 = $WshShell.CreateShortcut($Lnk2Path)',
        '    $Lnk2.TargetPath = Join-Path $InstallDir "Scan-Folder-Drop.bat"',
        '    $Lnk2.WorkingDirectory = $InstallDir',
        '    $Lnk2.Description = "Drag and drop a project folder here to scan for secrets locally"',
        '    $Lnk2.Save()',
        '  }',
        '}',
        'Write-Host "[VERIFIED] Xoras Sentry Standalone installed cleanly. Double-click the Desktop shortcut or drop any folder onto it." -ForegroundColor Green',
        '',
    ].join('\r\n');
    fs.writeFileSync(path.join(winStage, 'Install-Xoras-Sentry.ps1'), installPs1);

    // 4. Reversible PowerShell uninstaller — ReparsePoint + ownership verification before removing shortcuts/folders.
    const uninstallPs1 = [
        '#Requires -Version 5.1',
        '$ErrorActionPreference = "Stop"',
        '$InstallDir = Join-Path $env:LOCALAPPDATA "XorasSentry"',
        '$BinDir = Join-Path $InstallDir "bin-shim"',
        '',
        'function Assert-NotReparsePoint([string]$PathToCheck) {',
        '  if (Test-Path -LiteralPath $PathToCheck) {',
        '    $item = Get-Item -LiteralPath $PathToCheck -Force',
        '    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {',
        '      throw "FAIL-CLOSED: Refusing to delete symbolic link or junction at $PathToCheck"',
        '    }',
        '  }',
        '}',
        '',
        '$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")',
        'if ($UserPath) {',
        '  $Filtered = ($UserPath.Split(";") | Where-Object { $_ -ne "" -and $_ -ne $BinDir }) -join ";"',
        '  [Environment]::SetEnvironmentVariable("Path", $Filtered, "User")',
        '}',
        '$WshShell = New-Object -ComObject WScript.Shell',
        '$Desktop = [Environment]::GetFolderPath("Desktop")',
        '$StartMenu = Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs"',
        'foreach ($TargetFolder in @($Desktop, $StartMenu)) {',
        '  foreach ($Name in @("Xoras Sentry.lnk", "Xoras Sentry - Drop Folder to Scan.lnk")) {',
        '    $p = Join-Path $TargetFolder $Name',
        '    if (Test-Path -LiteralPath $p) {',
        '      Assert-NotReparsePoint $p',
        '      $sc = $WshShell.CreateShortcut($p)',
        '      if ($sc.TargetPath -like "$InstallDir*") { Remove-Item -LiteralPath $p -Force }',
        '    }',
        '  }',
        '}',
        'if (Test-Path -LiteralPath $InstallDir) {',
        '  Assert-NotReparsePoint $InstallDir',
        '  Remove-Item -LiteralPath $InstallDir -Recurse -Force',
        '}',
        'Write-Host "[VERIFIED] Xoras Sentry Standalone uninstalled cleanly." -ForegroundColor Green',
        '',
    ].join('\r\n');
    fs.writeFileSync(path.join(winStage, 'Uninstall-Xoras-Sentry.ps1'), uninstallPs1);

    const readmeWin = [
        `XORAS SENTRY STANDALONE v${CODE_VERSION} — WINDOWS`,
        '==================================================',
        'License: MIT | Runtime Dependencies: 0 | Scans send nothing out',
        '',
        'PREREQUISITE:',
        '  Node.js 18+ (https://nodejs.org) — no npm install or internet required after download.',
        '',
        'OPTION 1 — CLICK TO LAUNCH (PORTABLE, NO INSTALL):',
        '  Double-click Launch-Xoras-Sentry.bat',
        '  Starts a local-only server bound strictly to 127.0.0.1 with a random session token',
        '  and opens the Xoras Sentry UI in your default browser.',
        '',
        'OPTION 2 — DRAG-AND-DROP FOLDER SCAN:',
        '  Drag any project folder onto Scan-Folder-Drop.bat (or Launch-Xoras-Sentry.bat).',
        '  Runs all polyglot secret, AST, supply-chain, CI workflow, and SKILL.md gates locally.',
        '',
        'OPTION 3 — ONE-CLICK INSTALL (SHORTCUTS + CLI IN PATH):',
        '  Right-click Install-Xoras-Sentry.ps1 -> "Run with PowerShell"',
        '  (or run: powershell -ExecutionPolicy Bypass -File .\\Install-Xoras-Sentry.ps1)',
        '  Installs to %LOCALAPPDATA%\\XorasSentry, adds xoras-sentry to your User PATH,',
        '  and creates Desktop & Start Menu shortcuts (including a drag-and-drop target).',
        '',
        'UNINSTALL:',
        '  Run %LOCALAPPDATA%\\XorasSentry\\Uninstall-Xoras-Sentry.ps1',
        '',
    ].join('\r\n');
    fs.writeFileSync(path.join(winStage, 'README-WINDOWS.txt'), readmeWin);
}

function writeLinuxScripts(linStage) {
    const launchSh = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd -P)"

if ! command -v node >/dev/null 2>&1; then
  echo "[XORAS SENTRY] Node.js 18+ is required. Install Node.js from https://nodejs.org or your distro package manager." >&2
  exit 1
fi

if [ "$#" -gt 0 ] && [ -d "$1" ]; then
  exec node "$SCRIPT_DIR/bin/xoras-sentry.cjs" "$1" --secrets-only
fi

exec node "$SCRIPT_DIR/packaging/app/main.cjs" --app --open "$@"
`;
    fs.writeFileSync(path.join(linStage, 'launch.sh'), launchSh, { mode: 0o755 });

    const scanDropSh = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd -P)"

if ! command -v node >/dev/null 2>&1; then
  echo "[XORAS SENTRY] Node.js 18+ is required." >&2
  exit 1
fi

TARGET=""
EXTRA_ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--html" ] || [ "$arg" = "--history" ] || [ "$arg" = "--json" ]; then
    EXTRA_ARGS+=("$arg")
  elif [ -z "$TARGET" ]; then
    TARGET="$arg"
  fi
done

if [ -z "$TARGET" ]; then
  echo "Usage: ./scan-drop.sh <folder-path> [--html] [--history] [--json]" >&2
  exit 2
fi

if [ ! -d "$TARGET" ]; then
  echo "FAIL-CLOSED: Target directory does not exist: $TARGET" >&2
  exit 2
fi

if [ "\${#EXTRA_ARGS[@]}" -gt 0 ]; then
  exec node "$SCRIPT_DIR/bin/xoras-sentry.cjs" "$TARGET" --secrets-only "\${EXTRA_ARGS[@]}"
else
  exec node "$SCRIPT_DIR/bin/xoras-sentry.cjs" "$TARGET" --secrets-only
fi
`;
    fs.writeFileSync(path.join(linStage, 'scan-drop.sh'), scanDropSh, { mode: 0o755 });

    const desktopTemplate = `[Desktop Entry]
Type=Application
Name=Xoras Sentry
GenericName=Local-First Security Gate
Comment=Scan folders for leaked secrets, AST boundaries, supply-chain risks, and CI governance locally
Exec="__APP_DIR__/launch.sh" %F
Terminal=false
Categories=Development;Security;Utility;
Keywords=security;secrets;scanner;ast;gitleaks;xoras;
StartupNotify=true
`;
    fs.writeFileSync(path.join(linStage, 'xoras-sentry.desktop'), desktopTemplate, { mode: 0o644 });

    // Safe atomic installer: guards symlinks, prevents in-place self-wipe, escapes XDG Exec via Node (zero sed injection).
    const installSh = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd -P)"
APP_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/xoras-sentry"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/applications"

if ! command -v node >/dev/null 2>&1; then
  echo "FAIL-CLOSED: Node.js 18+ is required to install and run Xoras Sentry Standalone." >&2
  exit 1
fi

if [ -L "$APP_DIR" ]; then
  echo "FAIL-CLOSED: $APP_DIR is a symbolic link; refusing to overwrite." >&2
  exit 1
fi

mkdir -p "$BIN_DIR" "$APPS_DIR"

SAME_DIR=0
if [ -d "$APP_DIR" ]; then
  REAL_APP_DIR="$(cd "$APP_DIR" && pwd -P)"
  if [ "$SCRIPT_DIR" = "$REAL_APP_DIR" ]; then
    SAME_DIR=1
  fi
fi

if [ "$SAME_DIR" -eq 0 ]; then
  rm -rf "$APP_DIR"
  mkdir -p "$APP_DIR"
  cp -R "$SCRIPT_DIR"/. "$APP_DIR/"
fi

chmod +x "$APP_DIR/launch.sh" "$APP_DIR/scan-drop.sh" "$APP_DIR/install-linux.sh" "$APP_DIR/uninstall-linux.sh" "$APP_DIR/bin/xoras-sentry.cjs"

CLI_LINK="$BIN_DIR/xoras-sentry"
if [ -e "$CLI_LINK" ] && [ ! -L "$CLI_LINK" ]; then
  echo "NOTE: $CLI_LINK already exists as a non-symlink; leaving it untouched." >&2
else
  ln -sfn "$APP_DIR/bin/xoras-sentry.cjs" "$CLI_LINK"
fi

DESKTOP_FILE="$APPS_DIR/xoras-sentry.desktop"
if [ -L "$DESKTOP_FILE" ]; then
  echo "FAIL-CLOSED: $DESKTOP_FILE is a symbolic link; refusing to overwrite." >&2
  exit 1
fi

# Render XDG .desktop atomically via Node (strict XDG Exec quoting & escaping — immune to |, &, spaces)
node -e '
const fs = require("fs");
const [tmplPath, outPath, appDir] = process.argv.slice(1);
// XDG Desktop Entry Spec: inside double-quoted Exec arg, escape \\ " \` $
const xdgEscaped = appDir.replace(/([\\\\"\`$])/g, "\\\\$1");
const tmpl = fs.readFileSync(tmplPath, "utf8");
const rendered = tmpl.split("__APP_DIR__").join(xdgEscaped);
const tmp = outPath + "." + process.pid + ".tmp";
fs.writeFileSync(tmp, rendered, { mode: 0o644, flag: "wx" });
fs.renameSync(tmp, outPath);
' "$APP_DIR/xoras-sentry.desktop" "$DESKTOP_FILE" "$APP_DIR"

echo "[VERIFIED] Installed Xoras Sentry Standalone to $APP_DIR"
echo "  CLI symlink:    $CLI_LINK"
echo "  Desktop entry:  $DESKTOP_FILE (supports clicking to open UI or dropping a folder onto the icon)"
case ":\${PATH:-}:" in
  *":$BIN_DIR:"*) ;;
  *) echo "  Add to PATH:    export PATH=\\"$BIN_DIR:\\$PATH\\"" ;;
esac
`;
    fs.writeFileSync(path.join(linStage, 'install-linux.sh'), installSh, { mode: 0o755 });

    const uninstallSh = `#!/usr/bin/env bash
set -euo pipefail
APP_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/xoras-sentry"
BIN_LINK="$HOME/.local/bin/xoras-sentry"
DESKTOP_FILE="\${XDG_DATA_HOME:-$HOME/.local/share}/applications/xoras-sentry.desktop"

if [ -L "$BIN_LINK" ]; then
  TARGET="$(readlink "$BIN_LINK" || true)"
  if [ "$TARGET" = "$APP_DIR/bin/xoras-sentry.cjs" ]; then
    rm -f "$BIN_LINK"
  fi
fi

if [ -f "$DESKTOP_FILE" ] && [ ! -L "$DESKTOP_FILE" ] && grep -q "Xoras Sentry" "$DESKTOP_FILE"; then
  rm -f "$DESKTOP_FILE"
fi

if [ -d "$APP_DIR" ] && [ ! -L "$APP_DIR" ]; then
  rm -rf "$APP_DIR"
fi

echo "[VERIFIED] Uninstalled Xoras Sentry Standalone cleanly."
`;
    fs.writeFileSync(path.join(linStage, 'uninstall-linux.sh'), uninstallSh, { mode: 0o755 });

    const readmeLin = `XORAS SENTRY STANDALONE v${CODE_VERSION} — LINUX (Ubuntu / Debian / Fedora / Arch / WSL2)
================================================================================
License: MIT | Runtime Dependencies: 0 | Scans send nothing out

PREREQUISITE:
  Node.js 18+ (https://nodejs.org or your distribution package manager).

OPTION 1 — RUN PORTABLY (NO INSTALL):
  ./launch.sh                     # Opens local 127.0.0.1 token-gated App UI
  ./scan-drop.sh /path/to/project # Scans a folder immediately (exit 0 clean / 1 findings)

OPTION 2 — ONE-CLICK INSTALL (DESKTOP LAUNCHER + DRAG-AND-DROP + CLI):
  ./install-linux.sh
  Installs to ~/.local/share/xoras-sentry, links ~/.local/bin/xoras-sentry,
  and registers an XDG .desktop launcher that supports both click-to-launch
  and drag-and-drop folder scanning (%F).

UNINSTALL:
  ~/.local/share/xoras-sentry/uninstall-linux.sh
`;
    fs.writeFileSync(path.join(linStage, 'README-LINUX.txt'), readmeLin);
}

function build() {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'xoras-sentry-standalone-work-'));

    try {
        const artifacts = [];

        // 1. macOS DMG (copy existing verified standalone macOS DMG if present)
        const dmgCandidates = [
            path.join(ROOT, 'dist', 'next', `Xoras-Sentry-${CODE_VERSION}.dmg`),
            path.join(ROOT, 'dist', 'next', `Xoras-Sentry-${CODE_VERSION}-test.dmg`),
            path.join(ROOT, 'dist', `Xoras-Sentry-${CODE_VERSION}.dmg`),
            path.join(ROOT, 'dist', `Xoras-Sentry-${CODE_VERSION}-test.dmg`),
        ];
        const dmgSrc = dmgCandidates.find((p) => {
            if (!fs.existsSync(p)) return false;
            try { return fs.statSync(p).size > 1024; } catch (_e) { return false; }
        });
        if (dmgSrc && process.env.SKIP_MAC_BUILD !== '1') {
            const dmgName = `Xoras-Sentry-${VERSION}-macos-arm64.dmg`;
            const dmgDst = path.join(OUT, dmgName);
            fs.copyFileSync(dmgSrc, dmgDst);
            artifacts.push({
                file: dmgName,
                platform: 'macos',
                arch: 'arm64',
                format: 'dmg',
                requiresNode: false,
                installMode: 'drag-and-drop-to-applications',
                bytes: fs.statSync(dmgDst).size,
                sha256: sha256File(dmgDst),
            });
        }

        // 2. Windows Click/Drop & Installer Bundle (.zip)
        const winFolder = `Xoras-Sentry-${VERSION}-windows`;
        const winStage = path.join(work, 'win', winFolder);
        stageMitStandalone(winStage);
        writeWindowsScripts(winStage);
        const winZipName = `${winFolder}.zip`;
        const winZipPath = path.join(OUT, winZipName);
        execFileSync('/usr/bin/zip', ['-qr', winZipPath, winFolder], { cwd: path.join(work, 'win') });
        artifacts.push({
            file: winZipName,
            platform: 'windows',
            arch: 'x64/arm64',
            format: 'zip',
            requiresNode: true,
            installMode: 'click-launch-or-drop-folder-or-ps1-install',
            bytes: fs.statSync(winZipPath).size,
            sha256: sha256File(winZipPath),
        });

        // 3. Linux Click/Drop & Installer Bundle (.tar.gz)
        const linFolder = `Xoras-Sentry-${VERSION}-linux`;
        const linStage = path.join(work, 'lin', linFolder);
        stageMitStandalone(linStage);
        writeLinuxScripts(linStage);
        const linTgzName = `${linFolder}.tar.gz`;
        const linTgzPath = path.join(OUT, linTgzName);
        execFileSync('/usr/bin/tar', ['-czf', linTgzPath, linFolder], { cwd: path.join(work, 'lin') });
        artifacts.push({
            file: linTgzName,
            platform: 'linux',
            arch: 'x64/arm64',
            format: 'tar.gz',
            requiresNode: true,
            installMode: 'xdg-desktop-click-drop-or-install-sh',
            bytes: fs.statSync(linTgzPath).size,
            sha256: sha256File(linTgzPath),
        });

        // 4. VS Code / Cursor / Windsurf VSIX extension (clean non-test release .vsix)
        const vsixPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'packaging', 'vscode', 'package.json'), 'utf8'));
        const releaseVsixName = `xoras-sentry-vscode-${vsixPkg.version}.vsix`;
        const releaseVsixDst = path.join(OUT, releaseVsixName);
        const existingReleaseVsix = path.join(ROOT, 'dist', releaseVsixName);
        if (fs.existsSync(existingReleaseVsix) && fs.statSync(existingReleaseVsix).size > 1024) {
            fs.copyFileSync(existingReleaseVsix, releaseVsixDst);
        } else if (process.env.SKIP_MAC_BUILD !== '1') {
            execFileSync(process.execPath, [path.join(ROOT, 'packaging', 'vscode', 'build.cjs')], {
                cwd: ROOT,
                env: { ...process.env, RELEASE: '1', VSIX_OUT: OUT },
                stdio: 'pipe',
            });
            fs.rmSync(releaseVsixDst + '.sha256', { force: true });
        }
        if (fs.existsSync(releaseVsixDst)) {
            artifacts.push({
                file: releaseVsixName,
                platform: 'cross-platform-editor',
                arch: 'any',
                format: 'vsix',
                requiresNode: false,
                installMode: 'code-install-extension',
                bytes: fs.statSync(releaseVsixDst).size,
                sha256: sha256File(releaseVsixDst),
            });
        }

        // 5. Write INSTALL-STANDALONE.md
        const installMd = `# Xoras Sentry Standalone (${VERSION}) — Cross-Platform Click/Drop & Install Guide

**License:** MIT · **Runtime Dependencies:** 0 (Acorn vendored) · **Scans:** run on your computer and send nothing out

## macOS (Apple Silicon — Zero Node.js Required)
1. Verify checksum: \`shasum -a 256 -c SHA256SUMS --ignore-missing\`
2. Double-click \`Xoras-Sentry-${VERSION}-macos-arm64.dmg\` and drag **Xoras Sentry.app** into **Applications**.
3. Open **Xoras Sentry** from Applications (note: local ad-hoc builds require right-click → Open on first run until Apple Developer ID notarized).

## Windows (x64 / arm64 — Click, Drag-and-Drop, or One-Click Install)
1. Verify checksum: \`certutil -hashfile ${winZipName} SHA256\`
2. Right-click \`${winZipName}\` → **Extract All**.
3. Choose your workflow:
   - **Click to launch UI:** Double-click \`Launch-Xoras-Sentry.bat\`
   - **Drag-and-drop scan:** Drag any project folder onto \`Scan-Folder-Drop.bat\`
   - **One-click install (Shortcuts + CLI PATH):** Run \`powershell -ExecutionPolicy Bypass -File .\\Install-Xoras-Sentry.ps1\`
4. Uninstall anytime: \`%LOCALAPPDATA%\\XorasSentry\\Uninstall-Xoras-Sentry.ps1\`

## Linux (Ubuntu, Debian, Fedora, Arch, WSL2)
1. Verify checksum: \`sha256sum -c SHA256SUMS --ignore-missing\`
2. Extract: \`tar -xzf ${linTgzName} && cd ${linFolder}\`
3. Choose your workflow:
   - **Run portably:** \`./launch.sh\` (local UI) or \`./scan-drop.sh /path/to/repo\`
   - **Install CLI + XDG Desktop Launcher (click & drag-and-drop):** \`./install-linux.sh\`
4. Uninstall anytime: \`~/.local/share/xoras-sentry/uninstall-linux.sh\`

## Security Invariants
- Local UI binds strictly to \`127.0.0.1\` on an ephemeral port with Host-header validation (HTTP 421 on DNS rebinding), timing-safe 192-bit random session token, and strict CSP.
- Secret values are never printed in UI findings or uploaded anywhere.
- This MIT standalone package strictly excludes proprietary \`team/\` modules.
`;
        fs.writeFileSync(path.join(OUT, 'INSTALL-STANDALONE.md'), installMd);

        // 6. Write MANIFEST.json
        const manifest = {
            schema: 'xoras.sentry.standalone.manifest.v1',
            product: 'Xoras Sentry Standalone',
            version: CODE_VERSION,
            buildLabel: VERSION,
            license: 'MIT',
            generatedAtUtc: new Date().toISOString(),
            tags: pkg.keywords || [],
            editions: [
                { id: 'standalone', name: 'Xoras Sentry Standalone', license: 'MIT', platforms: ['macOS', 'Windows', 'Linux'] },
                { id: 'cli', name: 'Xoras Sentry Core CLI (npm/npx)', license: 'MIT', platforms: ['macOS', 'Windows', 'Linux'] },
                { id: 'secret-sentry', name: '@xorasprime/secret-sentry', license: 'MIT', platforms: ['macOS', 'Windows', 'Linux'] },
                { id: 'vscode', name: 'Xoras Sentry for VS Code / Cursor', license: 'MIT', platforms: ['macOS', 'Windows', 'Linux'] },
                { id: 'homebrew', name: 'Homebrew Formula (Local Tap)', license: 'MIT', platforms: ['macOS', 'Linux'] },
                { id: 'github-action', name: 'XORAS Sentry GitHub Action', license: 'MIT', platforms: ['GitHub Runners'] },
                { id: 'team', name: 'Xoras Sentry Team (Separate Commercial Product)', license: 'Proprietary', platforms: ['macOS', 'Windows', 'Linux'], status: 'Coming Soon' },
            ],
            artifacts,
        };
        fs.writeFileSync(path.join(OUT, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');

        // 7. Write SHA256SUMS across EVERY file in OUT
        const allFiles = fs.readdirSync(OUT).filter((f) => f !== 'SHA256SUMS').sort();
        const sumsText = allFiles.map((f) => `${sha256File(path.join(OUT, f))}  ${f}`).join('\n') + '\n';
        fs.writeFileSync(path.join(OUT, 'SHA256SUMS'), sumsText);

        console.log(`STANDALONE_RELEASE_BUILT: ${OUT}`);
        console.log(sumsText);
        return { outDir: OUT, manifest, sumsText };
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

if (require.main === module) {
    build();
}

module.exports = { build, stageMitStandalone };
