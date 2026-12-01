# XORAS Sentry
### Local-First Pre-Commit AST Env & Secret Boundary Scanner

> **Catch leaked API keys, undocumented `process.env` reads, and Next.js `'use client'` server-secret leaks locally before they are committed.**

[![License: Mixed MIT / BUSL-1.1](https://img.shields.io/badge/License-MIT%20%2B%20BUSL--1.1-blue.svg?style=flat-square)](LICENSE)

---

## How It Helps Your Workflow

1. **Prevents Client-Bundle Secret Leaks:** Detects `process.env.SECRET` and dynamic `process.env[expr]` reads inside Next.js `'use client'` components before build or commit.
2. **Catches Undocumented & Missing Env Vars:** Compares AST-extracted `process.env` references against `.sentry-schema.json` and `.env` / `.env.example` so missing or hallucinated variables fail fast in CI.
3. **Blocks Hardcoded Credentials Locally:** Combines AST string-literal extraction, Shannon entropy (`> 4.2` bits on credential assignments), and prefix rules (AWS `AKIA...`, Stripe `sk_live_` / `sk_test_` / `rk_live_` / `whsec_`, OpenAI, Google, etc.) with zero cloud upload.
4. **Drop-In Git & GitHub Actions Integration:** Runs as a git pre-commit hook (`scripts/install_hook.sh`) or GitHub Action (`action.yml`, `action/boundary_gate.cjs`) with an optional escaped HTML report (`--html`).

---

## Quickstart

```bash
# 1. Scan the current directory
npx xoras-sentry .

# 2. Scan only changed JS/TS files on your git branch
npx xoras-sentry --delta

# 3. Generate an escaped local HTML audit report (audit-report.html)
npx xoras-sentry . --html

# 4. Run the test suite & policy integrity check
npm test
node bin/env-integrity-sentry.cjs --verify
```

For CI signing (`action/boundary_gate.cjs` and `action/src/lib/signer.cjs`), set `XORAS_BOUNDARY_SIGNING_KEY` and `XORAS_PRINCIPAL_SECRET` (minimum 16 characters); both fail closed if unset.

---

## Honest Scope: What It Can and Cannot Do

| Capability | Status | Details & Boundaries |
| :--- | :---: | :--- |
| **JS/TS/JSX/TSX AST `process.env` & `'use client'` Guard** | **Supported** | Uses `esbuild` + `acorn` (`packages/core/src/scanner.cjs`). Flags direct `process.env.KEY`, `process.env['KEY']`, destructuring, and dynamic `process.env[expr]` in `'use client'` files. |
| **Known Key Prefixes & Credential Entropy** | **Supported** | Detects AWS, Stripe (`sk_live_`, `sk_test_`, `rk_live_`, `whsec_`), OpenAI, Google, and high-entropy credential assignments, plus `git log -p -n 100` (`--history`). |
| **Inter-Procedural Taint / Aliasing** | **Not Supported** | Does not track aliased references (`const e = process.env; e.SECRET`) or `import.meta.env`. |
| **Non-JS/TS File Scanning** | **Not Supported** | `scanner.cjs` and `--delta` scan `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs` only (not `.py`, `.yml`, `.tf`, `.json`). |
| **Boundary Certificate & Report Signing** | **Requires Secret** | `action/boundary_gate.cjs` and `signer.cjs` require explicit env secrets (`>= 16` chars) and timing-safe HMAC-SHA256 verification. |
| **tRPC API (`packages/api`)** | **Protected Stub** | Enforces HMAC-SHA256 Bearer verification (`XORAS_API_AUTH_SECRET`); backed by in-memory/mock router data. |

---

## Monorepo Architecture & Licensing

- **MIT Licensed:** Root workspace (`LICENSE`), `packages/core`, `packages/cli`, `packages/secret-sentry`, `packages/api` (private), `packages/db` (private).
- **BUSL-1.1 Licensed:** `packages/ui` and `packages/integrations` (Business Source License 1.1; see each package's `LICENSE` and `package.json`).

```text
xoras-sentry/
├── action/                 # GitHub Action & HMAC boundary gate (boundary_gate.cjs)
├── apps/web/               # Next.js web UI
├── bin/                    # Policy integrity verifier (env-integrity-sentry.cjs)
├── docs/                   # Technical specs & quickstart guides
├── packages/
│   ├── core/               # AST scanner, entropy analyzer, secret policy (MIT)
│   ├── cli/                # CLI entrypoint, escaped HTML reporter, safe janitor (MIT)
│   ├── secret-sentry/      # Scoped CLI distribution (MIT)
│   ├── ui/                 # Report visualization helpers (BUSL-1.1)
│   ├── integrations/       # Git hooks & Stripe webhook verifier (BUSL-1.1)
│   ├── api/                # tRPC router with Bearer auth middleware (private)
│   └── db/                 # Drizzle schema (private)
├── rules/                  # Default policy rules (hash-pinned)
└── tests/                  # Unit, fuzz, spectrum, and boundary suites
```

---

## Security & Vulnerability Reporting

See [SECURITY.md](SECURITY.md) and [SECURITY_MODEL.md](SECURITY_MODEL.md).
