![XORAS Sentry v2.0 — Polyglot AST, Supply-Chain, CI Workflow & SKILL.md Gate](docs/assets/xoras-sentry-v2-banner.jpg)

# XORAS Sentry (`v2.0.0`)

**Local-first, zero-dependency static security gate for secrets, environment boundaries, supply-chain manifests, CI workflows, and agent skill files.**

[![npm version](https://img.shields.io/npm/v/xoras-sentry?style=flat-square&color=10B981)](https://www.npmjs.com/package/xoras-sentry)
[![License: MIT + BUSL-1.1](https://img.shields.io/badge/License-MIT%20%2B%20BUSL--1.1-blue.svg?style=flat-square)](LICENSE)

XORAS Sentry runs entirely on the local machine or inside your CI runner with zero outbound telemetry and zero external runtime dependencies (Acorn is vendored directly in `packages/core/vendor/`). It exits non-zero when a rule fails so commits, pull requests, and releases fail closed.

✨If you find this project useful please consider staring us.⭐️

---

## What It Checks

| Gate Category | Files Scanned | Rules Enforced |
| :--- | :--- | :--- |
| **AST Environment & Client Boundary** | `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs` | Detects `process.env.KEY`, `process.env['KEY']`, destructuring, and dynamic `process.env[expr]` inside Next.js `'use client'` modules; validates references against `.sentry-schema.json` and `.env.example`. |
| **Polyglot Secret & Entropy Detection** | JS/TS, Python, Go, Rust, Shell, YAML, JSON, Markdown, `.env` | Matches known credential prefixes (AWS `AKIA...`, Stripe `sk_live_` / `rk_live_` / `whsec_`, OpenAI, Google, PEM private keys) and high-entropy credential assignments (`> 4.2` bits). |
| **Supply-Chain Manifest Audit** | `package.json`, lockfiles | Flags suspicious lifecycle scripts (`preinstall` / `postinstall` shell pipes, obfuscated loaders) and unpinned external tarball URLs. |
| **CI Workflow Governance (NIST SSDF)** | `.github/workflows/*.yml`, `*.yaml` | Flags third-party GitHub Actions not pinned to an immutable 40-character commit SHA (`WORKFLOW_UNPINNED_ACTION`) and unsafe `pull_request_target` patterns. |
| **Agent Skill & Cloud-Stub Integrity** | `SKILL.md`, APFS dataless stubs | Verifies skill manifests and flags unmaterialized APFS `SF_DATALESS` cloud stubs (`APFS_DATALESS_CLOUD_STUB`) so evicted files are never silently skipped. |

---

## Installation & Usage

```bash
# Run without installing
npx xoras-sentry .

# Install globally
npm install -g xoras-sentry
```

### Common Commands

```bash
# Scan the full working directory across all gates
xoras-sentry .

# Scan secrets, supply-chain, CI workflows, and skills (skip .sentry-schema.json env enforcement)
xoras-sentry . --secrets-only

# Scan only changed JS/TS files on the current git branch
xoras-sentry --delta

# Scan recent git commit history (last 100 commits)
xoras-sentry . --history

# Emit an escaped local HTML audit report (audit-report.html)
xoras-sentry . --html

# Verify rule-file integrity hash
node bin/env-integrity-sentry.cjs --verify
```

### Exit Codes

| Exit Code | Meaning |
| :---: | :--- |
| `0` | All enabled gates passed (`HIGH: 0`, `SUPPLY-CHAIN: 0`, `WORKFLOWS: 0`, `SKILLS: 0`). |
| `1` | One or more security findings detected; details printed with file path, line number, and rule ID. |

---

## GitHub Actions Integration

Pin to an immutable commit SHA:

```yaml
- name: XORAS Sentry v2.0.0 Security Gate
  run: |
    npx --yes xoras-sentry@2.0.0 . --secrets-only
```

For signed boundary certificates (`action/boundary_gate.cjs`), set `XORAS_BOUNDARY_SIGNING_KEY` and `XORAS_PRINCIPAL_SECRET` (minimum 16 characters); both fail closed if unset.

---

## Scope & Known Limitations

- **Supported:** Local static AST parsing (JS/TS), polyglot regex + Shannon entropy secret detection, `package.json` lifecycle checks, `.github/workflows` SHA-pinning governance, `SKILL.md` / dataless stub checks, and git pre-commit hooks (`scripts/install_hook.sh`).
- **Not Supported:** Whole-program inter-procedural taint tracking across aliased environment objects (e.g., `const e = process.env; e.SECRET`), runtime dynamic instrumentation, or cloud dashboard hosting.
- **Published Package vs. Repository:** The npm package (`xoras-sentry@2.0.0`) ships only the lean runtime files declared in `package.json`'s `files` array (`bin/`, `packages/core/src/`, `packages/core/vendor/`, `packages/cli/`, `action/`, `rules/`, `scripts/`). The repository also contains the test harnesses (`tests/`, `sandbox/`) and workspace packages (`packages/ui`, `packages/integrations`, `apps/web`).

---

## Verification & Repository Layout

```bash
# Run the full local test and verification suite
npm test

# Self-audit the repository
npm run audit
```

```text
xoras-sentry/
├── bin/                    # Zero-dep CLI entrypoint (xoras-sentry.cjs) & policy verifier
├── packages/
│   ├── core/               # Vendored Acorn AST scanner, polyglot secret & workflow gates (MIT)
│   ├── cli/                # CLI formatter, HTML reporter, delta & history modes (MIT)
│   ├── secret-sentry/      # Scoped CLI distribution (MIT)
│   ├── ui/                 # Report visualization components (BUSL-1.1)
│   └── integrations/       # Git hook & webhook helpers (BUSL-1.1)
├── action/                 # GitHub Action & HMAC boundary certificate gate
├── rules/                  # Hash-pinned default policy rules
├── docs/assets/            # Visual assets & specifications
└── tests/                  # Unit, fuzz, forensic v2, ignored-paths, and boundary suites
```

---

## Licensing & Security

- **MIT License:** Root package, `packages/core`, `packages/cli`, `packages/secret-sentry`.
- **BUSL-1.1 License:** `packages/ui`, `packages/integrations` (see individual `LICENSE` files).
- **Security Policy:** See [SECURITY.md](SECURITY.md) for responsible disclosure and verification procedures.
