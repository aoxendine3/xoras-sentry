# XORAS Sentry v2.0.0 — Forensic Verification & Empirical Benchmark Report

## 1. Architectural Summary

`xoras-sentry v2.0.0` eliminates external runtime dependency failures and expands structural scanning across polyglot source files, npm supply-chain manifests, GitHub Actions CI workflows, and agent `SKILL.md` specifications:

- **Zero External Runtime Dependencies:** Bundles `acorn@8.16.0` + `acorn-walk@8.3.5` (`packages/core/vendor/acorn_bundle.cjs`) alongside a line-preserving TypeScript/JSX normalizer and string/comment-aware lexical fallback (`packages/core/src/ts_jsx_stripper.cjs`). Runs immediately from a clean `git clone` or `npm install -g github:aoxendine3/xoras-sentry` without requiring native `esbuild` binaries.
- **Polyglot + Supply-Chain + CI + Skill Coverage (`20/20` Threat Vectors):**
  - JS/TS/JSX/TSX AST secret literal, static template/concatenation, `process.env` Next.js `'use client'` boundary enforcement, and obfuscated `eval` / `child_process` detection.
  - Bounded `4,096`-byte sliding-window (`256`-byte overlap) polyglot scanner for `.py`, `.rs`, `.c`, `.h`, `.cpp`, `.go`, `.zig`, `.sh`, `.env*`, `.yaml`, `.yml`, `.toml`, `.json`, `.pem`, `.key`, and `Dockerfile*` (immune to single-line `120 KB+` ReDoS payloads).
  - `package.json` lifecycle script exfiltration (`preinstall`/`install`/`postinstall` `curl|sh`, `wget`, `nc`, `eval`), `git+http://` insecure dependencies, typosquat package detection, and `.npmrc` plaintext `_authToken` + missing `ignore-scripts=true` checks.
  - `.github/workflows/*.yml` unpinned tag detection (enforcing 40-character commit SHAs) and `${{ github.event.* }}` untrusted `run:` shell-injection detection.
  - `SKILL.md` YAML frontmatter validation (`name` + `description`), broken relative markdown link auditing, and macOS AppleDouble (`._*`) / APFS `SF_DATALESS` stub detection.
- **Per-Invocation Isolation & Darwin Memory Fix:** Eliminates the global `fileCount` counter bug across repeated scans and replaces Darwin `os.freemem() / os.totalmem() < 0.02` (which misclassified macOS unified file-cache pressure and injected `100 ms` sleeps per directory) with actual V8 heap utilization (`v8.getHeapStatistics()`).

---

## 2. Empirical Before vs. After Benchmark (`Apple Silicon M4`, Node `v26.5.0`)

Benchmarks executed over `N = 200` iterations on the 20-vector polyglot threat + 10-file benign corpus and `N = 50` iterations on a 500-file (`252.8 KB`) polyglot directory pressure tree:

| Metric | Global Installed `v1.2.2` (Before) | GitHub `main` `v1.2.3` (`ec6a293`, Before) | Self-Contained `v2.0.0` (After) |
| :--- | :---: | :---: | :---: |
| **External `node_modules` Required** | Broken `0`-byte CLI stub | Yes (`acorn`, `acorn-walk`, `esbuild`) | **Zero (`0` external deps)** |
| **CLI Nonexistent Target Fails Closed** | No (`exit 0`, fake pass) | Yes (`exit 1`) | **Yes (`exit 1`)** |
| **20-Vector Threat Recall** | `2 / 20` (`10.0%`) | `4 / 20` (`20.0%`) | **`20 / 20` (`100.0%`)** |
| **10-File Benign False-Positive Rate** | `0 / 10` (`0.0%`) | `0 / 10` (`0.0%`) | **`0 / 10` (`0.0%`)** |
| **20-File Threat Corpus `p50` / `p95` / `p99`** | `0.34 ms` / `0.51 ms` / `0.64 ms`* | `0.80 ms` / `1.18 ms` / `1.52 ms` | **`0.64 ms` / `0.85 ms` / `1.18 ms`** |
| **500-File Polyglot Tree `p50` / `p95` / `p99`** | Exhausted `MAX_FILE_COUNT` after 10 runs* | `28.95 ms` / `30.88 ms` / `32.10 ms` | **`11.17 ms` / `12.51 ms` / `14.59 ms`** |
| **500-File Polyglot Throughput** | Aborted early* | `17,198.2 files/sec` (`8.29 MB/s`) | **`44,395.9 files/sec` (`21.41 MB/s`)** |
| **500-File Sweep RSS Delta** | `+0.56 MB`* | `+34.77 MB` | **`+9.13 MB` (`3.8x` lower)** |

*\*Global `v1.2.2` skipped non-JS extensions and permanently tripped a module-global `fileCount > 5000` counter after 10 runs, returning `0 ms` no-ops on runs 11–50.*

---

## 3. Cryptographic Receipt & Tamper-Detection Verification

- `xoras-sentry <dir> --sign` writes `.xoras-sentry-receipt.json` containing deterministic SHA-256 digests over scanned file contents and findings.
- `xoras-sentry <dir> --verify` recomputes file and finding hashes and fails closed (`exit 1`) on any 1-byte file modification or receipt mutation.
