# TESTING MANIFEST: XORAS Sentry (`v2.0.2`)

## 1. Overview
`xoras-sentry` (`v2.0.2`) is validated across 66 deterministic unit, integration, adversarial, polyglot, ReDoS, packaging, and UI security tests (`npm test`), plus post-deployment smoke and 15-run stability checks documented in [UNIVERSAL_POST_DEPLOYMENT_AUDIT.md](UNIVERSAL_POST_DEPLOYMENT_AUDIT.md).

## 2. Active Test Suites

| Suite | Path | Verified Scope |
| :--- | :--- | :--- |
| **Physical AST Sandbox** | `packages/core/tests/sandbox.test.cjs` | Acorn AST secret detection, Next.js `'use client'` boundary leaks, escaped HTML reports, timing-safe signatures |
| **Forensic v2 & ReDoS** | `tests/forensic_v2.test.cjs` | Fail-closed CLI exit codes, 120 KB single-line ReDoS `< 50 ms` (`36.08 ms` measured), 1-bit `--sign`/`--verify` tamper detection |
| **Polyglot Full & Delta** | `tests/polyglot_coverage.test.cjs` | Secrets across `.py`, `.yml`, `.tf`, `.tfvars`, `.hcl`, `.json`, `Dockerfile`, and `*.env` in full & `--delta` scans |
| **Precision / Recall Gauntlet** | `tests/precision_recall_gauntlet.test.cjs` | 100% recall on 10 high/critical secret & backdoor vectors; 0 false positives on 5 benign traps (`NODE_ENV`, SRI hashes, placeholders) |
| **Gitleaks v8.30.1 Parity** | `tests/leak_rules.test.cjs` | All 222 upstream rules, UTF-8 rune locations, allowlists, entropy floors, base64/hex decoding, `.gitleaksignore` |
| **Standalone App & Security** | `tests/app.test.cjs`, `tests/security_hardening.test.cjs` | `127.0.0.1` loopback binding, `421` Host check, 192-bit session token, `O_NOFOLLOW`, symlink traversal defense, secret redaction |
| **Cross-Platform Distribution** | `tests/standalone_distribution.test.cjs` | macOS/Windows/Linux/VSIX packaging, 20 GitHub topics, 26 npm keywords, README/landing-page parity |

## 3. Epistemic Scope
Zero findings under current detection rules confirms compliance with the active rule set (`222` Gitleaks + `20` native + AST/supply-chain/workflow/skill checks); it does not prove the absence of every possible secret, runtime vulnerability, or novel attack vector.
