# Leak-rule parity check (dev tool, not shipped)

Proves that Sentry's leak-rule engine (`packages/core/src/leak_rules/`) reports exactly what
gitleaks' own detector reports — same rule, lines, columns, secret and match — for the
same text. Run it whenever the rule pack is refreshed from a new gitleaks release.

Everything compared is value-free: secrets and matches are compared as SHA-256 digests.

## Steps

1. Shallow-clone gitleaks at the tag the pack names, into a scratch folder:
   `git clone --depth 1 --branch v8.30.1 https://github.com/gitleaks/gitleaks <scratch>/gitleaks-src`
2. Rebuild the pack from it: `python3 tools/port_gitleaks_rules.py <scratch>/gitleaks-src v8.30.1`
3. Build the reference harness: copy `glref/` to `<scratch>/gitleaks-src/cmd/glref/`, then
   `cd <scratch>/gitleaks-src && go build -o <scratch>/glref ./cmd/glref` (downloads Go modules).
4. Dump gitleaks' per-rule test cases: apply `dumpcases.patch` to
   `cmd/generate/config/utils/validate.go`, then
   `GL_DUMP=<scratch>/cases.jsonl go run ./cmd/generate/config <scratch>/out.toml`.
   Keep `<scratch>` private (`chmod 700`): the cases are secret-shaped strings.
5. Turn cases (or any files) into fragments, one JSON object per line:
   `{"id": "...", "b64": "<base64 of the text>", "path": "<file path>"}`.
6. Compare: `SENTRY=$PWD GLREF=<scratch>/glref node tools/leak_rules_parity/cmp.cjs <fragments.jsonl>`.
   The result must say `"different": 0`.

## Results for v8.30.1 (2026-12-22)

| Corpus | Fragments | Identical | Different |
| --- | ---: | ---: | ---: |
| gitleaks' own rule tests (6,396 true + 374 false positives, 220 rules) | 6,770 | 6,770 | 0 |
| Fuzzed: every true positive re-encoded (base64, nested base64, hex, percent, `\u` escapes, U+ code points), CRLF, non-ASCII neighbours, two secrets per fragment, path-rule file names | 57,564 | 57,564 | 0 |
| Broken UTF-8 around and inside every true positive (stray bytes, overlong forms, encoded surrogates, cut sequences, emoji) | 25,584 | 25,584 | 0 |
| Real files: every text file under `~/Developer` and the SSOT workspaces (1.79 GB) | 122,346 | 122,346 | 0 |

History (`gitleaks git` vs `auditHistory`, 18 local repos, 62 gitleaks findings, both honouring
`.gitleaksignore`): 0 missed. Sentry's 2 extra are keys typed into a merge resolution in the
planted test repo (gitleaks never reads merge commits).

Two bugs this check found and that are fixed: a 2 MB file with many candidate matches took 8.7 s
(line search was quadratic), and a 652 KB minified bundle with accented text never finished (an
ambiguous byte-to-character rule backtracked exponentially; it also differed from Go).

The line/column search (`location`) is a binary search instead of gitleaks' linear scan
(which made files with many candidate matches quadratic: 8.7 s for 2 MB, now under 0.2 s);
`tests/leak_rules.test.cjs` checks it against a verbatim transcription of gitleaks' function.
