# XORAS SENTRY // TECHNICAL SPECIFICATION (`v2.1.0`)

**Status:** Production Baseline (`v2.1.0`) · **Runtime Dependencies:** `0` · **License:** MIT (Core, CLI, Standalone, Action, VS Code Extension)

---

## 1. Architecture Overview

XORAS Sentry is a deterministic, local-first static security gate that scans entirely on the host machine or CI runner. A scan makes no network calls. The desktop app makes network calls to install a tool the user picks, to star the project when the user presses that button, and, when the GitHub command line is installed, to check sign-in status and read GitHub checks through it. All parsing, rule evaluation, entropy scoring, and cryptographic receipt generation run locally inside Node.js (`>= 18.0.0`) or inside the compiled Node Single Executable Application (SEA) binary on macOS.

### 1.1 Five Deterministic Gates

1. **Gate 1 — AST Environment & Client Boundary (`packages/core/src/scanner.cjs`)**
   - Uses vendored **Acorn** and **acorn-walk** (`packages/core/vendor/acorn_bundle.cjs`) plus a zero-dependency TypeScript/JSX stripper (`ts_jsx_stripper.cjs`).
   - Resolves `MemberExpression` (`process.env.KEY`, `process.env['KEY']`), `ObjectPattern` destructuring, `Literal`, `TemplateLiteral`, and binary string concatenation (`"sk_live_" + "..."`) to defeat split-token obfuscation.
   - Enforces Next.js `'use client'` boundaries so non-`NEXT_PUBLIC_*` variables cannot leak into client bundles.
   - Cross-references accessed environment variables against `.sentry-schema.json` and `.env.example` (Hallucination & Configuration Drift Guard).
   - AST file threshold: `2,097,152` bytes (2 MiB). Files above 2 MiB bypass AST parsing while remaining fully covered by bounded-window line scanning.

2. **Gate 2 — Polyglot Secret & Shannon Entropy Engine (`packages/core/src/leak_rules/`, `policy.cjs`, `entropy.cjs`)**
   - Bundles the complete **222-rule Gitleaks v8.30.1** rule pack (`MIT`, upstream SHA-256 `e163e53b9e7e8a8511e77271e2b323ed057759542a6d988258afe3a1fa329caf`) alongside **20 native credential patterns** and Shannon entropy scoring (`> 4.2` bits).
   - Scans JS/TS, Python (`.py`), YAML (`.yml`/`.yaml`), Terraform/HCL (`.tf`/`.tfvars`/`.hcl`), JSON (`.json`), `Dockerfile`, `*.env`, Go, Rust, C/C++, Zig, Shell, Ruby, PHP, Java, Kotlin, Swift, TOML, INI, and PEM/KEY files in both full-tree and `--delta` modes.
   - **ReDoS Defense:** Bounded `4,096`-byte scan window with `256`-byte overlap guarantees sub-50 ms completion on adversarial 120 KB single-line inputs.
   - Respects `.gitleaksignore` and `.sentry-ignore` deterministically; never prints raw secret values in standalone UI output.

3. **Gate 3 — Supply-Chain Manifest Audit (`packages/core/src/supply_chain.cjs`)**
   - Inspects `package.json`, `.npmrc`, and lockfiles for malicious `preinstall` / `postinstall` shell pipes, obfuscated remote loaders, typosquats, and unpinned external tarball URLs.

4. **Gate 4 — CI Workflow Governance (NIST SSDF)**
   - Scans `.github/workflows/*.yml` and `*.yaml` to enforce immutable 40-character commit SHA pinning (`WORKFLOW_UNPINNED_ACTION`) and flag unsafe `pull_request_target` patterns.

5. **Gate 5 — Agent Skill & APFS Cloud-Stub Integrity**
   - Validates `SKILL.md` manifests against structural/injection defects.
   - Detects macOS APFS `SF_DATALESS` cloud-evicted stubs (`APFS_DATALESS_CLOUD_STUB`) using file metadata flags without triggering blocking cloud downloads, ensuring evicted files are never silently skipped.

---

## 2. Cryptographic Receipts & Tamper Evidence

- **Receipt Schema:** `xoras.sentry.receipt.v2` (`bin/xoras-sentry.cjs`).
- **Canonical Payload Digest:** Computes a deterministic SHA-256 Merkle root over version, gate counts, scanned file/byte counts, `contentMerkleSha256`, and the SHA-256 digest of findings.
- **HMAC-SHA256 Signing & Verification:** Requires `XORAS_SENTRY_SIGNING_KEY` (or `XORAS_PRINCIPAL_SECRET`, minimum 16 characters); fails closed if missing. Verified using constant-time `crypto.timingSafeEqual`. A single-bit change to either the receipt or any scanned source file fails `--verify`.
- **Symlink Hardening (`O_NOFOLLOW`):** Receipt writes open `.xoras-sentry-receipt.json` with `fs.constants.O_NOFOLLOW` so a planted symlink causes immediate `ELOOP` refusal rather than arbitrary file overwrite.

---

## 3. Standalone Cross-Platform Runtime Security Model (`packaging/app/`)

The Standalone Edition runs a local-only HTTP server (`server.cjs`) and optional Command Center (`command_center.cjs`) across **macOS**, **Windows**, and **Linux**:

| Control | Mechanism |
| :--- | :--- |
| **Network Binding** | Strictly `127.0.0.1` on an ephemeral OS-assigned port (`0`). Never listens on `0.0.0.0`. |
| **DNS Rebinding Guard** | Strict `Host === 127.0.0.1:<port>` verification; mismatches return `HTTP 421`. |
| **Session Authentication** | Per-process 192-bit random token (`crypto.randomBytes(24).toString('hex')`) verified via `crypto.timingSafeEqual`. Command Center swaps one-time query token for `HttpOnly; SameSite=Strict` cookie and redirects to `/`. |
| **Content Security Policy** | `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. |
| **Path Confinement** | `allowedDir()` resolves via `fs.realpathSync()` and rejects any target outside the user's home directory. |
| **Safe Browser Launch** | `platform.cjs` (`isSafeOpenUrl`) permits only `http://127.0.0.1:*` and `https://*` URLs free of shell metacharacters (`&`, `|`, `;`, `$`, `` ` ``, `<`, `>`, quotes, whitespace) before invoking `open`, `cmd.exe /c start`, or `xdg-open`. |
| **Reversible Changes** | Pre-commit hooks (`# xoras-sentry-hook v1`), workflows (`# xoras-sentry-workflow v1`), CLI symlinks, and Linux/Windows installations refuse to overwrite foreign files or symlinks and verify ownership marks before removal. |

---

## 4. Packaging & Distribution Boundaries

- **MIT Standalone Packager (`packaging/build-standalone.cjs`):** Packages strictly MIT components (`bin/`, `packages/core/`, `packages/cli/`, `packaging/app/`, `lab/`, `rules/`, `LICENSE`, `NOTICE`, `SECURITY.md`) into `dist/standalone/`:
  - macOS: `Xoras-Sentry-<v>-macos-arm64.dmg` (Swift WKWebView + Node SEA binary; zero Node.js required)
  - Windows: `Xoras-Sentry-<v>-windows.zip` (`Launch-Xoras-Sentry.bat`, `Scan-Folder-Drop.bat`, `Install-Xoras-Sentry.ps1`, `Uninstall-Xoras-Sentry.ps1`)
  - Linux: `Xoras-Sentry-<v>-linux.tar.gz` (`launch.sh`, `scan-drop.sh`, `install-linux.sh`, `uninstall-linux.sh`, `xoras-sentry.desktop`)
  - Editor: `xoras-sentry-vscode-<extV>.vsix`
  - Verification: `MANIFEST.json` + `SHA256SUMS` computed from exact disk bytes.
- **IP Isolation:** Proprietary `team/` files (Xoras Sentry Team) are explicitly excluded from all MIT standalone archives and npm packages.

---

## 5. Known Boundaries (Honest Scope)

- Static single-file AST + polyglot regex/entropy; does not perform whole-program inter-procedural alias taint tracking across dynamic object aliases.
- Local macOS `.dmg` builds are ad-hoc signed (`codesign --sign -`); distribution across third-party Macs without Gatekeeper override requires Apple Developer ID signing and notarization.
- Windows `.zip` and Linux `.tar.gz` portable bundles require Node.js 18+ on the target host.
- See [UNIVERSAL_POST_DEPLOYMENT_AUDIT.md](UNIVERSAL_POST_DEPLOYMENT_AUDIT.md) for verified `v2.1.0` release hashes, channel parity, and empirical test metrics.
