![XORAS Sentry v2.0 — Polyglot AST, Supply-Chain, CI Workflow & SKILL.md Gate](docs/assets/xoras-sentry-v2-banner.jpg)

# XORAS Sentry (`v2.0.2`)

**Local-first, zero-dependency static security gate & cross-platform standalone app for secrets, AST environment boundaries, supply-chain manifests, CI workflows, and agent skill files.**

[![npm version](https://img.shields.io/npm/v/xoras-sentry?style=flat-square&color=10B981)](https://www.npmjs.com/package/xoras-sentry)
[![License: MIT + BUSL-1.1](https://img.shields.io/badge/License-MIT%20%2B%20BUSL--1.1-blue.svg?style=flat-square)](LICENSE)
[![Platforms: macOS | Windows | Linux](https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux-0ea5e9.svg?style=flat-square)](#standalone-edition-click-drag-and-drop--install)
[![Runtime Dependencies: 0](https://img.shields.io/badge/Runtime%20Dependencies-0-10B981.svg?style=flat-square)](#technical-specifications)
[![Scans run on your computer](https://img.shields.io/badge/Scans%20run-on%20your%20computer-10B981.svg?style=flat-square)](#security-invariants)

**Official Channels & Verification:** [Landing Page & Installer (`v2.0.2`)](https://aoxendine3.github.io/xoras-sentry/#install) · [GitHub Release `v2.0.2` & `SHA256SUMS`](https://github.com/aoxendine3/xoras-sentry/releases/tag/v2.0.2) · [All Release Tags](https://github.com/aoxendine3/xoras-sentry/tags) · [npm (`xoras-sentry@2.0.2`)](https://www.npmjs.com/package/xoras-sentry) · [Universal Post-Deployment Audit](https://aoxendine3.github.io/xoras-sentry/audit.html) ([Markdown](docs/UNIVERSAL_POST_DEPLOYMENT_AUDIT.md))

**Discoverability Tags:** `xoras-sentry` · `secret-scanner` · `secrets-detection` · `ast-security` · `static-analysis` · `sast` · `devsecops` · `supply-chain-security` · `github-actions` · `nist-ssdf` · `pre-commit` · `gitleaks` · `local-first` · `zero-telemetry` · `zero-dependency` · `standalone-app` · `nextjs-security` · `polyglot` · `cross-platform` · `agent-security`

XORAS Sentry scans **on your own machine or CI runner**. A scan sends nothing out, and there is **no usage tracking**. The desktop app goes online to install a tool you pick, to star the project if you press that button, and, if you have GitHub's command line, to check your sign-in and show your GitHub checks. It has **zero external runtime dependencies** (Acorn is vendored directly in `packages/core/vendor/` alongside all **222 Gitleaks v8.30.1** MIT rules and **20 native patterns**). When any enabled gate fails, the process exits non-zero (`1`) so commits, pull requests, and releases fail closed.

✨ If you find this project useful, please consider starring the repository. ⭐️

---

## Editions & Versions (Choose Your Distribution)

XORAS Sentry is available as a **Standalone Desktop / Click-and-Drop Edition** alongside the CLI, editor, package-manager, CI, and commercial Team distributions:

| Edition / Version | What It Is | Platforms | Node Required? | License | Primary Entry |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Xoras Sentry Standalone** *(New)* | Click-to-launch local App UI (`127.0.0.1`), drag-and-drop folder scanner, built-in Command Center, and CLI shim | macOS (`.dmg`), Windows (`.zip`), Linux (`.tar.gz`) | **No** on macOS `.dmg` (Node SEA) · Node 18+ on Win/Linux portable | **MIT** | `npm run build:standalone` → `dist/standalone/` |
| **Core CLI (`xoras-sentry`)** | Zero-dependency terminal scanner, git delta/history mode, HTML report generator, and HMAC-signed receipts | macOS, Windows, Linux | Node 18+ | **MIT** | `npx xoras-sentry .` / `npm i -g xoras-sentry` |
| **Secret Sentry (`@xorasprime/secret-sentry`)** | Where Xoras Sentry started. Our first scanner, under its first name. It still works and runs this scanner, but new work lands here | macOS, Windows, Linux | Node 18+ | **MIT** | `npx @xorasprime/secret-sentry` (or just use `xoras-sentry`) |
| **VS Code / Cursor Extension (`.vsix`)** | Inline real-time squiggles as you type (222 Gitleaks + Sentry Native rules); never displays secret values | VS Code, Cursor, VSCodium, Windsurf | No | **MIT** | `npm run build:vscode` → `code --install-extension` |
| **Homebrew Formula** | SHA-256 pinned formula for the exact published `xoras-sentry@2.0.2` npm tarball (local tap) | macOS, Linuxbrew | Via formula | **MIT** | `packaging/homebrew/xoras-sentry.rb` |
| **GitHub Action (`aoxendine3/xoras-sentry`)** | Composite SHA-pinned CI workflow gate + optional HMAC boundary certificates | GitHub Runners | Runner built-in | **MIT** | `uses: aoxendine3/xoras-sentry@<40-char-sha>` |
| **Xoras Sentry Team** *(Separate Product)* | Commercial enterprise suite: 12-view Command Center, Malware Shield, operator-triggered live-key checks, Ed25519 + SHA-256 PDF/JSON audit packs | macOS, Windows, Linux | Bundled / Node 22+ | **Proprietary** *(Coming Soon)* | Separate commercial release (`team/` excluded from MIT bundles) |

---

## Standalone Edition: Click, Drag-and-Drop & Install

Build all cross-platform MIT standalone bundles locally with cryptographic verification (`SHA256SUMS` + `MANIFEST.json`):

```bash
# Build cross-platform MIT standalone artifacts into dist/standalone/
npm run build:standalone

# (macOS only) Rebuild native Swift WKWebView .app, single-executable Node SEA binary, and .dmg
npm run build:mac
```

Every build emits `dist/standalone/SHA256SUMS` and `dist/standalone/MANIFEST.json`. Proprietary `team/` modules are **strictly excluded** from all MIT standalone archives.

### macOS (Apple Silicon — Drag & Drop, Zero Node.js Required)

**Direct Download:** [Xoras-Sentry-2.0.2-macos-arm64.dmg](https://github.com/aoxendine3/xoras-sentry/releases/download/v2.0.2/Xoras-Sentry-2.0.2-macos-arm64.dmg) (`49 MB`) · [SHA256SUMS](https://github.com/aoxendine3/xoras-sentry/releases/download/v2.0.2/SHA256SUMS)

1. Verify integrity:
   ```bash
   shasum -a 256 -c SHA256SUMS --ignore-missing
   ```
2. Double-click **`Xoras-Sentry-2.0.2-macos-arm64.dmg`**.
3. **Drag `Xoras Sentry.app` into `Applications`**.
4. Open **Xoras Sentry** from Applications.
   - *Note:* Local builds are ad-hoc signed (not yet Apple Developer ID notarized); on first launch right-click **Xoras Sentry.app → Open**.
   - Inside the app, click to scan any folder, inspect full git history, install reversible pre-commit hooks, add SHA-pinned GitHub workflows, install the VS Code extension, or open the local Command Center.

### Windows (x64 / arm64 — Click, Drag-and-Drop, or One-Click Installer)

**Direct Download:** [Xoras-Sentry-2.0.2-windows.zip](https://github.com/aoxendine3/xoras-sentry/releases/download/v2.0.2/Xoras-Sentry-2.0.2-windows.zip) (`439 KB`) · [SHA256SUMS](https://github.com/aoxendine3/xoras-sentry/releases/download/v2.0.2/SHA256SUMS)

Prerequisite: [Node.js 18+](https://nodejs.org) (zero `npm install` or internet required after download).

1. Verify integrity:
   ```powershell
   certutil -hashfile Xoras-Sentry-2.0.2-windows.zip SHA256
   ```
2. Right-click **`Xoras-Sentry-2.0.2-windows.zip`** → **Extract All**.
3. Pick your workflow:
   - **Click to launch local App UI:** Double-click **`Launch-Xoras-Sentry.bat`** (opens token-authenticated UI on `http://127.0.0.1:<port>`).
   - **Drag-and-drop folder scan:** Drag any project folder directly onto **`Scan-Folder-Drop.bat`** (or `Launch-Xoras-Sentry.bat`) to scan immediately and generate an escaped local `audit-report.html`.
   - **One-click install (Desktop + Start Menu + CLI in PATH):** Right-click **`Install-Xoras-Sentry.ps1`** → *Run with PowerShell*, or run:
     ```powershell
     powershell -ExecutionPolicy Bypass -File .\Install-Xoras-Sentry.ps1
     ```
     Installs cleanly into `%LOCALAPPDATA%\XorasSentry`, adds `xoras-sentry` to your User PATH, and creates Desktop & Start Menu shortcuts (including a drag-and-drop folder scanner shortcut).
4. **Uninstall cleanly anytime:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\XorasSentry\Uninstall-Xoras-Sentry.ps1"
   ```

### Linux (Ubuntu, Debian, Fedora, Arch, WSL2 — Click, Drop & XDG Installer)

**Direct Download:** [Xoras-Sentry-2.0.2-linux.tar.gz](https://github.com/aoxendine3/xoras-sentry/releases/download/v2.0.2/Xoras-Sentry-2.0.2-linux.tar.gz) (`411 KB`) · [SHA256SUMS](https://github.com/aoxendine3/xoras-sentry/releases/download/v2.0.2/SHA256SUMS)

Prerequisite: Node.js 18+ (`sudo apt install nodejs` or [nodejs.org](https://nodejs.org)).

1. Verify integrity:
   ```bash
   sha256sum -c SHA256SUMS --ignore-missing
   ```
2. Extract:
   ```bash
   tar -xzf Xoras-Sentry-2.0.2-linux.tar.gz
   cd Xoras-Sentry-2.0.2-linux
   ```
3. Pick your workflow:
   - **Run portably (no install):**
     ```bash
     ./launch.sh                     # Opens local 127.0.0.1 App UI in browser
     ./scan-drop.sh /path/to/project # Scans folder immediately (exit 0 clean / 1 findings)
     ```
   - **One-click install (CLI + Desktop Launcher with Drag-and-Drop `%F`):**
     ```bash
     ./install-linux.sh
     ```
     Installs into `~/.local/share/xoras-sentry`, links `~/.local/bin/xoras-sentry`, and registers `~/.local/share/applications/xoras-sentry.desktop` (click to open UI, or drop a folder onto the launcher icon to scan it).
4. **Uninstall cleanly anytime:**
   ```bash
   ~/.local/share/xoras-sentry/uninstall-linux.sh
   ```

---

## Core CLI, VS Code, Homebrew & GitHub Actions

### Core CLI (npm / npx)

```bash
# Run immediately without installing
npx xoras-sentry .

# Install globally
npm install -g xoras-sentry

# Common commands
xoras-sentry .                  # Full scan across all 5 gates
xoras-sentry . --secrets-only   # Secrets, supply-chain, CI workflows & skills (skip schema env check)
xoras-sentry --delta            # Changed files on current git branch (ideal for pre-commit)
xoras-sentry . --history        # Full git commit history audit
xoras-sentry . --html           # Emit XSS-escaped local HTML report (audit-report.html)
xoras-sentry . --json           # Machine-readable JSON output
xoras-sentry . --sign           # Emit HMAC-SHA256 + Merkle receipt (.xoras-sentry-receipt.json)
xoras-sentry . --verify         # Verify receipt & detect 1-bit source/receipt tampering
node bin/env-integrity-sentry.cjs --verify
```

### VS Code / Cursor / VSCodium / Windsurf Extension

```bash
RELEASE=1 npm run build:vscode
code --install-extension dist/xoras-sentry-vscode-0.1.0.vsix
```

### Homebrew (Local Tap)

See [packaging/homebrew/README.md](packaging/homebrew/README.md) for the SHA-256 pinned `xoras-sentry.rb` formula.

### GitHub Actions (SHA-Pinned)

Pin third-party actions to an immutable 40-character commit SHA:

```yaml
- name: XORAS Sentry v2.0.2 Security Gate
  uses: aoxendine3/xoras-sentry@f6122974b223c44075f5abab5a73723625b2eed8 # v2.0.2
  with:
    target_path: .
    fail_on_secrets: 'true'
```

Or run via `npx`:

```yaml
- name: XORAS Sentry v2.0.2 Security Gate
  run: npx --yes xoras-sentry@2.0.2 . --secrets-only
```

For signed boundary certificates (`action/boundary_gate.cjs`), set `XORAS_BOUNDARY_SIGNING_KEY` and `XORAS_PRINCIPAL_SECRET` (minimum 16 characters); both fail closed if unset.

---

## Five Deterministic Security Gates

| Gate Category | Files Scanned | Rules Enforced |
| :--- | :--- | :--- |
| **1. AST Environment & Client Boundary** | `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs` | Vendored Acorn AST resolves `process.env.KEY`, `process.env['KEY']`, destructuring, template literals, and split-token concatenation inside Next.js `'use client'` modules; validates references against `.sentry-schema.json` and `.env.example`. |
| **2. Polyglot Secret & Entropy Engine** | JS/TS, Python (`.py`), YAML (`.yml`/`.yaml`), Terraform (`.tf`/`.tfvars`/`.hcl`), JSON (`.json`), Go, Rust, C/C++, Zig, Shell, Ruby, PHP, Java, Kotlin, Swift, Dockerfile, `.properties`, `.xml`, `.sql`, TOML, INI, PEM, `.env*`, `.pypirc`, `.netrc` (full scan & `--delta`) | Combines **222 Gitleaks v8.30.1** rules (MIT) + **20 native credential patterns** (AWS, Stripe, OpenAI, Anthropic, GitHub, Google, PEM private keys) + Shannon entropy (`> 4.2` bits) with 4 KB bounded-window ReDoS protection. |
| **3. Supply-Chain Manifest Audit** | `package.json`, `.npmrc`, lockfiles | Flags malicious `preinstall` / `postinstall` shell pipes, obfuscated loaders, typosquats, and unpinned external tarball URLs. |
| **4. CI Workflow Governance (NIST SSDF)** | `.github/workflows/*.yml`, `*.yaml` | Flags third-party GitHub Actions not pinned to an immutable 40-character commit SHA (`WORKFLOW_UNPINNED_ACTION`) and unsafe `pull_request_target` patterns. |
| **5. Agent Skill & Cloud-Stub Integrity** | `SKILL.md`, macOS APFS `SF_DATALESS` stubs | Verifies agent skill manifests and detects unmaterialized APFS `SF_DATALESS` iCloud stubs (`APFS_DATALESS_CLOUD_STUB`) so evicted files are never silently skipped. |

---

## Technical Specifications

See [docs/TECHNICAL_SPEC.md](docs/TECHNICAL_SPEC.md) for the complete architecture specification.

| Specification | Verified Value |
| :--- | :--- |
| **Version** | `2.0.2` (Standalone build label: `2.0.2-standalone` / `RELEASE=1` for `2.0.2`) |
| **Runtime Dependencies** | `0` (Acorn & acorn-walk vendored in `packages/core/vendor/`) |
| **Secret Rule Pack** | `222` Gitleaks v8.30.1 rules (`MIT`, SHA-256 verified) + `20` native patterns + Shannon entropy (`> 4.2` bits) |
| **AST Size Threshold** | `2,097,152` bytes (2 MiB) per file for full AST parse; larger files still undergo bounded-window line scanning |
| **ReDoS Protection** | Bounded `4,096`-byte scan window with `256`-byte overlap; verified `< 50 ms` on 120 KB single-line inputs |
| **Receipt Schema** | `xoras.sentry.receipt.v2` (canonical SHA-256 Merkle root + timing-safe HMAC-SHA256, `O_NOFOLLOW` symlink refusal) |
| **Exit Codes** | `0` = all enabled gates passed · `1` = findings detected or fail-closed error |
| **Supported OS** | macOS 13+ (Apple Silicon native `.dmg` SEA + CLI) · Windows 10/11 (x64/arm64) · Linux (Ubuntu/Debian/Fedora/Arch/WSL2) |
| **Node.js Requirement** | None for macOS `.dmg` SEA binary · Node.js `>= 18.0.0` for npm CLI & Windows/Linux portable bundles |

### Security Invariants

- **Strict Loopback Binding:** The Standalone App and Command Center bind exclusively to `127.0.0.1` on an ephemeral random port.
- **DNS-Rebinding Defense:** Every request with a mismatched `Host` header is rejected with `HTTP 421`.
- **Per-Run Session Token:** Every launch mints a fresh 192-bit (`crypto.randomBytes(24)`) token checked via `crypto.timingSafeEqual`.
- **Strict CSP, no phoning home:** Standalone UI enforces `default-src 'none'` (app) / `default-src 'self'` (Command Center), `frame-ancestors 'none'`, and never phones home.
- **Symlink & Overwrite Refusal:** Receipt writing uses `O_NOFOLLOW`; git hooks, workflows, and Linux/Windows installers refuse to overwrite foreign files or follow symlink traps, and every change is undoable.
- **Zero Secret Disclosure:** Findings report file path, line number, and rule ID — never raw secret values in UI output or logs.

---

## Scope & Known Limitations

- **Supported:** Local static JS/TS AST parsing (including split-token string/template resolution), polyglot regex + Shannon entropy detection, `package.json`/`.npmrc` supply-chain checks, `.github/workflows` 40-char SHA-pinning, `SKILL.md` & APFS `SF_DATALESS` checks, git delta/history scanning, reversible pre-commit hooks, signed receipts, and cross-platform standalone desktop/portable launchers.
- **Not Supported:** Whole-program inter-procedural taint tracking across aliased environment objects (e.g., `const e = process.env; e.SECRET`), runtime dynamic instrumentation, or cloud-hosted dashboards.
- **Code Signing Status:** Local macOS `.dmg` builds are ad-hoc signed for local verification; public distribution without Gatekeeper prompts requires Apple Developer ID signing and notarization. Windows `.zip` and Linux `.tar.gz` portable bundles require Node.js 18+ until platform-native SEA binaries are built on native Windows/Linux runners.
- **Published npm Package vs. Repository:** The npm package (`xoras-sentry@2.0.2`) ships strictly the lean runtime declared in `package.json`'s `files` array. The repository also contains the test suites (`tests/`), standalone packager (`packaging/`), lab (`lab/`), workspace packages (`packages/ui`, `packages/integrations`, `apps/web`), and separate commercial source (`team/`, proprietary).

---

## Verification & Repository Layout

```bash
# Run the full test & verification suite (core, forensic v2, hardening, leak rules, app, standalone distribution)
npm test

# Run standalone distribution, tags, landing page, and cross-platform installer tests
npm run test:standalone

# Self-audit this repository fail-closed
npm run audit

# Sync GitHub repository topics from packaging/github-topics.json (requires authenticated `gh`)
bash scripts/apply-github-topics.sh
```

```text
xoras-sentry/
├── bin/                        # Zero-dep CLI entrypoint (xoras-sentry.cjs) & policy verifier
├── packages/
│   ├── core/                   # Vendored Acorn AST scanner, 222 Gitleaks rules, entropy & workflow gates (MIT)
│   ├── cli/                    # CLI formatter, HTML reporter, delta & history modes (MIT)
│   ├── secret-sentry/          # Scoped CLI distribution (@xorasprime/secret-sentry, MIT)
│   ├── ui/                     # Report visualization components (BUSL-1.1)
│   └── integrations/           # Git hook & webhook helpers (BUSL-1.1)
├── packaging/
│   ├── app/                    # Cross-platform local-only Standalone App UI & Command Center server (MIT)
│   ├── build.cjs               # macOS native Swift .app + Node SEA + .dmg builder
│   ├── build-standalone.cjs    # Cross-platform MIT Standalone packager (macOS, Windows, Linux, VSIX, SHA256SUMS)
│   ├── github-topics.json      # Canonical 20-tag GitHub discoverability manifest
│   ├── homebrew/               # Hash-pinned Homebrew formula (xoras-sentry.rb)
│   ├── mac/                    # Swift WKWebView native macOS wrapper & icon generator
│   └── vscode/                 # VS Code / Cursor / Windsurf extension (.vsix) builder
├── action/                     # GitHub Action & HMAC boundary certificate gate
├── rules/                      # Hash-pinned default policy rules
├── docs/                       # GitHub Pages landing page (docs/index.html), TECHNICAL_SPEC.md, assets
├── scripts/                    # Pre-commit hook installer, ignore builder & GitHub topic sync script
├── tests/                      # Unit, fuzz, forensic v2, app, and standalone distribution suites
└── team/                       # Separate proprietary commercial product (Xoras Sentry Team — excluded from MIT bundles)
```

---

## Licensing & Security

- **MIT License:** Root package, `packages/core`, `packages/cli`, `packages/secret-sentry`, `packaging/` (Standalone Edition & VS Code extension), `action/`, `rules/`, `lab/`. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
- **BUSL-1.1 License:** `packages/ui`, `packages/integrations` (see individual `LICENSE` files).
- **Proprietary (All Rights Reserved):** `team/` (Xoras Sentry Team — separate commercial product; strictly excluded from all MIT npm and Standalone releases).
- **Security Policy:** See [SECURITY.md](SECURITY.md) and [SECURITY_MODEL.md](SECURITY_MODEL.md) for responsible disclosure and verification procedures.
