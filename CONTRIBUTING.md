# Contributing to XORAS Sentry

Thank you for your interest in contributing to **XORAS Sentry** — a local-first, zero-dependency static security gate and cross-platform standalone app.

## Core Principles

1. **Zero Runtime Dependencies:** Core scanner and CLI paths (`bin/`, `packages/core/src/`, `packages/cli/`, `packaging/app/`) must remain free of external runtime npm dependencies.
2. **Fail-Closed By Default:** Missing paths, malformed configs, symlink traps (`O_NOFOLLOW`), bad signatures, or security findings must always fail closed (`exit 1`), never silently pass.
3. **Zero Outbound Telemetry:** Never introduce analytics, phone-home beacons, or unprompted network requests.
4. **Honest Scope & Evidence:** Every PR must include real, runnable tests and never claim capabilities that are not verified on disk.

## Development Workflow

```bash
# Clone and install dev tools (esbuild for packaging builds)
git clone https://github.com/aoxendine3/xoras-sentry.git
cd xoras-sentry
npm ci

# Run the full test & adversarial verification suite
npm test

# Run the standalone cross-platform distribution test suite
npm run test:standalone

# Run Python security utility tests (OOB Watchdog & Omega Bridge)
python3 tests/test_oob_watchdog.py
python3 tests/test_omega_bridge.py

# Self-audit the repository (must pass with 0 findings)
npm run audit
```

## Pull Request Checklist

- [ ] All unit, adversarial, and regression tests pass (`npm test`, `npm run lab:test`).
- [ ] Self-audit passes with exit code `0` (`npm run audit`).
- [ ] Any GitHub Actions workflow changes pin third-party actions to full 40-character commit SHAs with minimal `permissions:`.
- [ ] No real secrets, tokens, or proprietary files are included in diffs or test fixtures (use clearly synthetic test tokens only).
- [ ] Documentation (`README.md`, `docs/TECHNICAL_SPEC.md`, `CHANGELOG.md`) is updated to match behavioral changes.

## Security Disclosures

Do **not** open public issues for security vulnerabilities. Follow the private disclosure process in [SECURITY.md](SECURITY.md).

## Code of Conduct

All contributors and maintainers are expected to uphold our [Code of Conduct](CODE_OF_CONDUCT.md).
