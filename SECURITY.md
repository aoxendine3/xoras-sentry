# Security Policy

## Supported Versions

We are committed to securing the `integrity-sentry-core` ecosystem. The following versions are currently receiving security updates:

| Version | Supported          |
| ------- | ------------------ |
| 1.2.x   | :white_check_mark: |
| < 1.2.0 | :x:                |

## Reporting a Vulnerability

If you discover a security vulnerability within this project, please do NOT open a public issue. Instead, follow these steps:

1. **Email us**: Send a detailed report to arvant.apex@gmail.com.
2. **Details**: Include a proof of concept, the exact AST or runtime impact, and remediation suggestions.
3. **Timeline**: We aim to acknowledge receipt within 24 hours and provide an attestation resolution within 7 days.

## Fail-Closed Signing & Auth Requirements

All cryptographic signing and API authentication paths fail closed when required secrets are missing or shorter than 16 characters:

- `XORAS_PRINCIPAL_SECRET`: Required (16+ chars) for HS256 principal JWT signing/verification in `action/src/lib/signer.cjs`.
- `XORAS_BOUNDARY_SIGNING_KEY`: Required (16+ chars) for boundary certificate signing/verification in `action/boundary_gate.cjs`.
- `XORAS_API_AUTH_SECRET`: Required (16+ chars) for HMAC-SHA256 Bearer verification in `packages/api/src/trpc.ts`.

Never commit `.npmrc` tokens or live API credentials; use CI secrets and `node bin/env-integrity-sentry.cjs --verify` before release.

## Our Commitment to Integrity

This project utilizes a **Hybrid AST Engine** and **Constant-Time Cryptography** to prevent timing attacks and data leakage. All reported vulnerabilities are handled with immediate priority under Level-4 governance.
