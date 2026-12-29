# Changelog

All notable changes to **XORAS Sentry** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
