# Changelog

All notable changes to **XORAS Sentry** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.1] - 2027-01-01

### Fixed
- Synchronized npm package README, GitHub README, GitHub Pages landing pages (`index.html`, `docs/index.html`), Homebrew docs, and workspace version metadata to `2.1.1` so npm and GitHub display identical, zero-drift version headers.
- Preserved direct standalone desktop installer links (`v2.0.2` `.dmg`/`.zip`/`.tar.gz`) with zero broken downloads.

## [2.1.0] — 2026-12-31
- **Secret Sentry is now Xoras Sentry.** `@xorasprime/secret-sentry` was our first scanner. Version 1.1.0 still works and runs this scanner, prints one line pointing here, and is marked on npm as moved to `xoras-sentry`.
- New npm keywords, so people looking for workflow, AST, supply-chain and AI-agent (`SKILL.md`) checks can find us.
- **First screen.** Before anything else the app says what you get, what not to expect, where your data goes and how we make money. People who already have Sentry see it once.
- **A note about once a week** asks how it went, after a scan, in the corner. It replaces the one-time star card. Close it and it stays away for a week.
- **What Sentry Team adds** is listed on the Results screen and in the Command Center, marked as needing a Team key. Nothing that was free has moved.
- The Command Center is now labelled XORAS Sentry Command Center, and it no longer calls itself a test build when it runs inside the app.
- **Fixed in `xoras-sentry-cli` 1.2.4 and `@xorasprime/secret-sentry` 1.0.2:** both now run the current scanner. Older versions installed scanner 1.2.2, which missed many keys, and they deleted files with "audit" or "report" in their name from the top of the scanned folder and emptied `src/data/ledger.json` when it was over 10 MB. Please update.
- **Finds ordinary passwords in the files people really leak:** `.env`, `.git-credentials`, `.netrc`, `.pgpass`, `.htpasswd` and other password-hash files, database dumps, WordPress, PHP, Django and Rails settings, FTP, mail and database client settings, and `.ini`, `.conf` and `.properties` files. Before, a password with no special shape was missed. Works with `--history` too. Blanks, references, example files and test folders are left alone.
- **A setting name missing from `.sentry-schema.json` fails the scan only if the project has that file.** Otherwise it is shown for information.
- **Fixed:** a `--json` report over 64 KB was cut off when passed to another program.
- One huge unbroken line (about 15 MB in the case found) no longer stops a scan. The file is read in overlapping slices, and keys around it are still reported. Everything else scans as before.

## [2.0.2] — 2026-12-29 — Polyglot Full & Delta Coverage, Lab Bench, Parity & Post-Deployment Audit

### Added
- **Full Polyglot & `--delta` Coverage:** Extended `scanner.cjs` and `--delta` git-staged scanning across Python (`.py`), YAML (`.yml`/`.yaml`), Terraform/HCL (`.tf`/`.tfvars`/`.hcl`), JSON (`.json`), `Dockerfile`, and `*.env` files alongside JS/TS, Rust, Go, C/C++, Zig, Shell, Ruby, PHP, Java, Kotlin, Swift, TOML, INI, and PEM/KEY.
- **Standalone SEA Lab Bench & Parity Bundling:** Sealed Sentry Lab (`/lab`, `/api/info`, `/api/scan`, `/api/dart`) and `tools/leak_rules_parity/README.md` inside the standalone single-executable and cross-platform bundles.
- **Guided Remediation Playbooks:** Added step-by-step rotation, working-tree scrub, and git-history remediation guidance in the Standalone App findings drawer.
- **Universal Post-Deployment Verification Audit:** Added [docs/UNIVERSAL_POST_DEPLOYMENT_AUDIT.md](docs/UNIVERSAL_POST_DEPLOYMENT_AUDIT.md) and live [audit.html](https://aoxendine3.github.io/xoras-sentry/audit.html) verifying GitHub Release `v2.0.2` (`7/7` assets), npm `xoras-sentry@2.0.2` tarball parity, 20 GitHub discoverability topics, 15-run stability soak, and epistemic scope disclaimers.

### Fixed & Hardened
- Anchored OpenAI/AWS/token regexes with `(?<![A-Za-z0-9_-])` boundaries, required multiline base64 key bodies on `PEM_Private_Key`, exempted `NODE_ENV` from `CLIENT_BOUNDARY_LEAK`, excluded pure hex/SRI hashes in `entropy.cjs`, and moved `APFS_DATALESS_CLOUD_STUB` reporting cleanly to `stats.skipped.dataless` to eliminate false-positive floods.

## [2.0.1] — 2026-12-28 — Cross-Platform Installer & Packaging Refinements
- Refined standalone distribution checks, Homebrew SHA-256 formula alignment, and cross-platform launcher handling.

## [2.0.0] — Standalone Cross-Platform Edition & Security Hardening

### Added
- **Cross-Platform Standalone Edition (`packaging/build-standalone.cjs`):**
  - **macOS (`Xoras-Sentry-2.0.0-standalone-macos-arm64.dmg`):** Native Swift WKWebView `.app` + Node SEA single executable (zero Node.js required on host), drag-and-drop to Applications.
  - **Windows (`Xoras-Sentry-2.0.0-standalone-windows.zip`):** `Launch-Xoras-Sentry.bat` (click-to-launch), `Scan-Folder-Drop.bat` + `packaging/app/drop_scan.cjs` (drag-and-drop folder scan with zero `cmd.exe` user-input parsing), `Install-Xoras-Sentry.ps1` / `Uninstall-Xoras-Sentry.ps1` (Desktop + Start Menu shortcuts, User PATH shim, ReparsePoint symlink guards).
  - **Linux (`Xoras-Sentry-2.0.0-standalone-linux.tar.gz`):** `launch.sh`, `scan-drop.sh`, `install-linux.sh`, `uninstall-linux.sh`, and XDG `xoras-sentry.desktop` with quoted/escaped `%F` drag-and-drop support.
  - **VS Code / Cursor Extension:** Clean release `xoras-sentry-vscode-0.1.0.vsix` bundled alongside `INSTALL-STANDALONE.md`, `MANIFEST.json`, and byte-verified `SHA256SUMS`.
  - Strict MIT-only IP boundary excluding proprietary commercial modules.
- **Discoverability Metadata & Tags:** Added 26 npm keywords, `homepage`, `bugs`, and `engines` to `package.json`, enriched subpackage and VS Code keywords, added canonical 20-topic `packaging/github-topics.json` + `scripts/apply-github-topics.sh`, and JSON-LD `SoftwareApplication` metadata on landing pages.
- **Cross-Platform Runtime Layer (`packaging/app/platform.cjs`):** Strict URL allowlist validator (`parseSafeOpenUrl`), safe cross-OS browser launch (`open` / `rundll32.exe` / `xdg-open`), `revealPath`, `pickFolder`, `appDataDir`, and cross-OS `killProcessTree`.
- **Hardened Python Security Utilities:**
  - `scripts/oob_watchdog.py` + `tests/test_oob_watchdog.py`: Three-Root fail-closed `0xDEAD0000 -> 0xBEAF0000` IFC taint gate, closed-world AST visitor with constitutional module denylist, race-safe `O_NOFOLLOW` atomic locks, and non-destructive disk health monitor.
  - `scripts/omega_bridge.py` + `scripts/omega_bridge_ui.html` + `tests/test_omega_bridge.py`: Loopback-only HTTP/1.1 HMAC-SHA256 IPC bridge with Authenticate-Then-Mutate nonce fencing, inbound sanitizer, append-only WORM hash-chained `bridge_audit.jsonl`, `Host` DNS-rebinding guard (`421`), strict CSP, and working WebCrypto client.
- **Governance & Documentation:** Added `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, upgraded `README.md`, upgraded `docs/TECHNICAL_SPEC.md` from v1.2 to v2.0.0, and unified `docs/index.html` and `index.html` into a zero-egress, strict-CSP v2.0.0 landing page.

### Security & Fixes
- Blocked `cmd.exe` metacharacters (`%`, `^`, `!`, `(`, `)`), encoded CRLF, userinfo, and non-canonical loopback IPs in `platform.cjs`.
- Fixed detached `--app --open` lifecycle in `packaging/app/main.cjs` when launched with `/dev/null` stdin (Linux `.desktop` `Terminal=false`).
- Fixed `/api/reveal` parent traversal (`..`) and leaf-symlink escape via `allowedPath()` in `packaging/app/server.cjs`.
- Replaced `sed` substitution in `install-linux.sh` with atomic Node XDG `.desktop` rendering immune to `|`, `&`, spaces, and in-place reinstall wipes.
- Hardened `packages/core/` with 222 Gitleaks v8.30.1 rules (`MIT`), split-token AST resolution, bounded-window ReDoS protection, and `O_NOFOLLOW` receipt writing.

## [1.2.2] — Initial Institutional AST Release
- Vendored Acorn AST scanner, Next.js `'use client'` boundary checks, `.sentry-schema.json` validation, and GitHub Actions workflow gate.
