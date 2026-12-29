# XORAS Sentry (`v2.0.2`) — Universal Post-Deployment Verification Audit (Local & Remote)

**Owner / Publisher:** XORAS Systems  
**Release Tag:** [`v2.0.2`](https://github.com/aoxendine3/xoras-sentry/releases/tag/v2.0.2) (`commit f6122974b223c44075f5abab5a73723625b2eed8`)  
**Landing Page:** [https://aoxendine3.github.io/xoras-sentry/](https://aoxendine3.github.io/xoras-sentry/)  
**npm Package:** [`xoras-sentry@2.0.2`](https://www.npmjs.com/package/xoras-sentry)  
**All Release Tags:** [https://github.com/aoxendine3/xoras-sentry/tags](https://github.com/aoxendine3/xoras-sentry/tags)

---

## 1. Distribution Channel Parity Matrix

| Channel | Endpoint | Verified Version / Digest | Status |
| :--- | :--- | :--- | :--- |
| **GitHub Repository (`main`)** | `https://github.com/aoxendine3/xoras-sentry` | `v2.0.2` · `20` discoverability topics · `0` open PRs | **VERIFIED** |
| **GitHub Release (`v2.0.2`)** | `https://github.com/aoxendine3/xoras-sentry/releases/tag/v2.0.2` | `7/7` release assets live (`HTTP 302` CDN redirect verified) | **VERIFIED** |
| **GitHub Pages Landing Page** | `https://aoxendine3.github.io/xoras-sentry/#install` | `HTTP 200` · `v2.0.2` macOS/Windows/Linux/VSIX/npm/Action links | **VERIFIED** |
| **npm Registry (`latest`)** | `https://registry.npmjs.org/xoras-sentry/latest` | `2.0.2` (`162,854 B`, SHA-1 `e48819070c9afdcfd786b74e1531c7f8087a45d5`) | **VERIFIED** |
| **Clean `npx` Execution** | `npx xoras-sentry@2.0.2 --version` | `xoras-sentry v2.0.2` (zero external runtime dependencies) | **VERIFIED** |
| **macOS Standalone `.app`** | `Xoras-Sentry-2.0.2-macos-arm64.dmg` → `Xoras Sentry.app` | Installed & executed (`xoras-sentry v2.0.2`, ad-hoc `codesign` valid) | **VERIFIED** |

---

## 2. Cryptographic Artifact Manifest (`v2.0.2`)

| Artifact | Size (Bytes) | SHA-256 Digest | Verification Scope |
| :--- | ---: | :--- | :--- |
| `Xoras-Sentry-2.0.2-macos-arm64.dmg` | `51,048,784` | `61752ac1133302f432b34612138e04ca42577790c149746b4b38672ecfb81343` | Downloaded, checksum-matched, installed & executed on macOS arm64 |
| `Xoras-Sentry-2.0.2-windows.zip` | `453,970` | `70f73f6e49b10e0382eb5f194b7670a1c754d793310eb7927be3f6c68f0b1749` | Downloaded & SHA-256 verified; portable Node 18+ bundle |
| `Xoras-Sentry-2.0.2-linux.tar.gz` | `424,657` | `908ebfb7396cf3ba3c2c0e77474e55250089412dc7805de1a6d56f715d037a4e` | Downloaded & SHA-256 verified; portable Node 18+ bundle |
| `xoras-sentry-vscode-0.1.0.vsix` | `105,735` | `3f9720b9c074a6cf25866810d5edcf666e4e21a2d928f242c66d8c3737a0bd81` | Downloaded & SHA-256 verified |
| `xoras-sentry-2.0.2.tgz` (npm) | `162,854` | `f4212a986fe80181a8ad585e3c46298a4b022e0fa0f379e412d142942e992eae` | Independently fetched from `registry.npmjs.org` & `npx`-tested |

---

## 3. Empirical Test, Stability & Degradation Evidence

1. **Automated Suite (`npm test`):** `66/66` tests passing across AST client-boundary checks, 222 Gitleaks v8.30.1 rules, 20 native patterns, polyglot full & `--delta` scanning (`.py`, `.yml`, `.tf`, `.tfvars`, `.hcl`, `.json`, `Dockerfile`, `*.env`), supply-chain manifests, NIST SSDF 40-char workflow SHA pinning, `SKILL.md` / APFS `SF_DATALESS` stub detection, XSS-safe HTML reporting, and `127.0.0.1` loopback security.
2. **Host Shared-Memory Gate Preservation:** In restricted sandbox execution where `shm_open` is blocked by OS sandbox policy, 5 POSIX shared-memory tests initially failed (`67/72`); re-executed on a native host supporting POSIX shared memory, all `5/5` passed (`72/72` combined). Both runs are preserved transparently.
3. **15-Run Consecutive Stability Soak (macOS SEA Binary):** `15/15` consecutive runs succeeded with `0` crashes, `p50 = 69.2 ms`, `max = 72.7 ms`.
4. **Adversarial ReDoS Bound:** `120 KB` single-line pathological input scanned in `36.08 ms` (standalone core) / `80.7 ms` (full SEA CLI spawn), confirming bounded `4,096`-byte window behavior without catastrophic backtracking.
5. **Fail-Closed Degradation:** Verified non-zero exit (`1`) on missing target paths, tampered `.xoras-sentry-receipt.json` files (1-bit flip), symlink receipt traps (`O_NOFOLLOW`), and non-loopback `Host` headers (`HTTP 421`).

---

## 4. Known Boundaries & Epistemic Disclaimer

- **Rule-Set Scope:** Zero findings means zero detections under XORAS Sentry `v2.0.2`'s current static rules (`222` Gitleaks + `20` native + AST/manifest/workflow/skill checks). It does **not** prove the absence of every possible secret, inter-procedural alias leak, runtime vulnerability, or novel backdoor.
- **Platform & Signing Status:** macOS `.dmg` builds are ad-hoc signed (`codesign --sign -`; right-click → **Open** on first launch until Apple Developer ID notarization is completed). Windows `.zip` and Linux `.tar.gz` bundles are remote-download and checksum verified; native host OS execution telemetry is tracked separately.
