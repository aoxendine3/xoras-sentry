# Is acorn needed? AST vs plain patterns — measured

*Sentry Lab test build, 2026-12-21. Local measurement only; nothing published.*

## Question

`xoras-sentry@2.0.0` ships acorn 8.16.0 + acorn-walk 8.3.5 as a 218 KB minified bundle
(`packages/core/vendor/acorn_bundle.cjs`). Supply-chain scanners such as Socket tend to flag minified
vendored code. Does the AST path catch anything that plain line patterns miss?

## Method

`lab/measure_ast.cjs` runs both paths on every JS/TS file and diffs the results by file, line and type:

- **AST path:** the shipping `deepAudit()` (acorn parse, then the client boundary guard, literal and
  property checks and `process.env` tracking for the hallucination guard).
- **Plain path:** the shipping line scanner `scanPolyglotText()` plus a regex for `process.env.X` and
  `process.env['X']`, with the same `'use client'` boundary rule.

Output is file, line and type only. No secret values are printed.

## Results

| Corpus | JS/TS files | Secrets found only by AST | Secrets found only by plain | Env vars only AST saw | Env vars only plain saw |
|---|---:|---:|---:|---:|---:|
| Owner repos in `~/Developer` (Lampwise web, Creator Studio, xoras-app, JarvisBot, others) | 144 | 0 | 2 | 0 | 3 (in test files) |
| Third-party code: two Next.js/Vite `node_modules` trees | 10,338 | 0 | 0 | 2 (`const { X } = process.env`) | 6 (mentions in strings/comments) |
| Lab fixture set (18 labelled cases, `lab/fixtures.cjs`) | 18 | 2 | 1 | — | — |

AST cost on the 10,338-file corpus: 2.1 s against 0.6 s for plain (both single-threaded).

On the fixtures, the shipping scanner scores **precision 1.00, recall 0.75** (9 of 12 positives). The
plain baseline scores **precision 1.00, recall 0.67** (8 of 12).

What only the AST caught (both are Next.js client boundary cases):

1. `"use client"` + `const { DATABASE_URL } = process.env` (destructuring).
2. `"use client"` + `process.env[name]` (computed access).

What the AST path **missed** that plain patterns caught:

3. A real-shaped token in a `//` comment. The AST walker never sees comments, and the JS path does
   not run the line scanner.

What **neither** caught, although the AST code is written to catch it:

4. Keys split across concatenation (`"sk_" + "live_…"`) or template literals. `resolveStaticString()`
   can join them, but `deepAudit()` returns early when the **raw** file text matches no pattern and
   has no `process.env` or `'use client'`. A split key never matches raw, so the resolver never runs.
   Separately, the resolver only runs for object properties, not for `const x = …`.

## Verdict

**Keep AST parsing, because it is the only thing behind Sentry's Next.js client boundary guard.**
That guard is Sentry's distinctive feature, and regex does it badly: destructuring can be done with
a regex but is fragile, and computed access cannot be done reliably. Across 10,000+ real files the
AST added **no** extra plain-secret detections, so it should not be sold as a general secret-finding
advantage. Its value is the client boundary guard.

## Recommendations

1. **Declare acorn as a normal pinned dependency and delete the vendored bundle.**
   `"dependencies": { "acorn": "8.16.0", "acorn-walk": "8.3.5" }` (exact versions, no caret). Both
   are MIT and widely used; acorn has no dependencies, and acorn-walk depends only on acorn. The install
   size is about the same (~270 KB on disk compared with the 218 KB bundle). Scanners then see a
   known package with provenance instead of minified vendored code. The existing `try/catch` in
   `scanner.cjs` already falls back to `require('acorn')`, so the only change is making that path the
   only one.
2. **Fix the prefilter** so that split strings reach the resolver: also run the AST pass when the file
   contains `+` or a template literal next to a known prefix fragment (`sk_`, `ghp_`, `AKIA`, …).
   Also run the resolver in `VariableDeclarator` and `AssignmentExpression`, not only in `Property`.
3. **Close the comment gap:** run `scanPolyglotText()` on JS/TS files too, or have acorn collect
   comments (`onComment`) and line-scan them.
4. Add the 18 lab fixtures to CI so that recall is tracked from release to release.

Reproduce: `node lab/measure_ast.cjs <dir> [<dir>…]` (set `LAB_CORPUS=1` to include `dist/` code), and
`node lab/sentry-lab.cjs --fixtures`.
