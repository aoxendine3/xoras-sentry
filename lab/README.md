# Sentry Lab — test build

Local-only test edition of Secret Sentry. **Not a release.** It does not change the published
`xoras-sentry@2.0.0` or `@xorasprime/secret-sentry@1.0.1`, it bumps no version, and it is not in the npm `files` list.

```bash
npm run lab          # Command Center at http://127.0.0.1:4317/ (binds 127.0.0.1 only); old lab page at /lab
npm run lab:test     # lab tests
```

| Piece | File |
|---|---|
| Server + CLI (`--scan <dir>`, `--fixtures`, `--dart`, `--history <repo>`) | `sentry-lab.cjs` |
| Engine: scan, receipt, reproducibility, fixtures P/R, DART stage, history compare | `engine.cjs` |
| 18 labelled fixtures (tokens generated from a seed at run time, never committed) | `fixtures.cjs` |
| AST vs plain-pattern measurement | `measure_ast.cjs` |
| Generated history repo + Sentry vs gitleaks | `history_repo.cjs`, `history_compare.cjs` |
| Command Center data layer: scan, history, CI/CD, parity, rules reports | `command.cjs` |
| Runs one report in a child process, so the server never blocks on git | `cc-worker.cjs` |
| Command Center page (`/`): shell, styles, page logic, 3D constellation | `ui/index.html`, `ui/cc.css`, `ui/cc.js`, `ui/constellation.js` |
| Old lab page (`/lab`) | `ui/lab.html`, `ui/app.js` |
| three.js 0.170.0, MIT, copied locally (same approach as Lampwise `Globe3D.jsx`) | `ui/vendor/` |

**Receipt.** The receipt is a SHA-256 over the engine versions, the rules hash, the file-content Merkle root, the file count and the sorted
findings (file, line, type). It has no timestamps and no values. It is signed with HMAC-SHA256 using a local key created on first run
at `~/.sentry-lab/receipt.key`. "Reproducible" means a second scan of the same folder gave the same receipt.

**DART stage.** It runs `SSOT_Agentic_Brain/tests/test_dart_cage_lattice.py` unchanged, under its own name, "DART cage lattice
(MERIDIAN Layer 1)". DART has no semver, so its version is the content hash of the test file and `core/memory/dart_db.py`. As it always
does, the test rewrites `memory/catch_log/DART_CAGE_LATTICE_RECEIPT.json`.

Reports: `docs/ACORN_AST_REPORT.md`, `docs/drafts/DRAFT_history_vs_gitleaks.md` (draft, not for publication).

## Command Center

Our monitor for everything Sentry can watch. Every number on it comes from a real run on this machine; nothing is mocked.

| Screen | What it reads |
|---|---|
| Overview | posture strip (8 numbers), constellation, severity, engines, findings over time, CI gate, top rules, file types, coverage |
| Constellation | every file on a globe in path order (one band per top-level folder); spikes coloured by worst severity; commits as beads on the outer orbit; arcs from a commit to the file it put a secret in. Click any point. |
| Findings | `scanSource` on the folder: severity chips, engine and category filters, search, by rule / file type / folder |
| Rules | 24 Sentry native rules + 222 gitleaks-rules (v8.30.1), with hits now and in history |
| Timeline | `auditHistory`: every commit on every ref, merge resolutions (gitleaks skips merges) and AST finds called out |
| CI/CD | `.github/workflows` parsed, the Sentry gate, SHA pinning, `auditGitHubWorkflow` + `auditPackageJson`, last 25 runs via read-only `gh run list` |
| Parity | the Results table in `tools/leak_rules_parity/README.md` (6,770 / 57,564 / 25,584 / 122,346 identical, 0 different) |

Endpoints: `GET /api/dirs?path=`, `GET /api/parity`, `GET /api/rules`, `POST /api/cc/scan|history|ci {target}`, `POST /api/demo-repo`.
All targets must sit inside the home folder; POST checks the Origin, every request checks the Host (421 otherwise, against DNS rebinding).
"Build demo history repo" writes `~/.sentry-lab/demo-history` (the generated scenarios plus one merge resolution).

**Values never leave the scan.** Native Sentry traces are never passed on, because their literal description and context quote the
value; leak-rule context is redacted (any run of 12+ token characters). Commit subjects and run titles pass through a softer redaction
(20+ characters that mix letters and digits).

**Severity is the lab's, from the rule name.** Private keys, cloud, payment, source-host, chat and AI provider keys are critical; other
specific rules high; generic and entropy matches medium; undocumented environment variables low; supply-chain and workflow findings keep
the scanner's own severity.

**Design direction.** We looked at current SOC and security dashboard guidance (an emergency must be visible without scrolling, hence the
fixed posture strip), grouped security sidebars with severity badges, and repo-as-point-cloud views (Holy Graph, dep-tree). We chose a
graphite instrument panel with one accent colour; colour is kept for severity and state. The sidebar idea carries over from the Bible and
Lampwise apps; the layout (posture strip, side drawer, globe) is new. Checked at 1024×620 and 1024×640.

**Known limits.** History needs the folder to be a repository root. A folder under the home folder that is not a repository takes about
15 s to scan, because the home folder itself is an empty git repository and the scanner's ignored-file listing walks all of it before its
own 15 s timeout. A repository whose `.git` is evicted by iCloud can time out; the Command Center says so instead of hanging.
