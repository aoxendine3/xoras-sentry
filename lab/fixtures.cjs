'use strict';
// Sentry Lab (test build) fixture set. Token-shaped strings are generated at run time from a
// fixed seed (never committed, never real, never valid for any service), so the receipt is
// reproducible and the repo itself stays clean for secret scanners and push protection.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FIXTURE_VERSION = 'sentry-lab-fixtures/1.0.0';
const AL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
function fake(tag, n, alphabet = AL) {
  let out = '', i = 0;
  while (out.length < n) {
    const h = crypto.createHash('sha256').update(`sentry-lab:${tag}:${i++}`).digest();
    for (const b of h) { if (out.length < n) out += alphabet[b % alphabet.length]; }
  }
  return out;
}
const j = (...p) => p.join(''); // keeps prefixes and bodies apart in this source file

// Each case: file, content, expected = [{ line, kind }] where kind is 'secret' or 'boundary'.
// Negatives have expected = [].
function cases() {
  return [
    { id: 'aws-literal', file: 'src/aws.js', why: 'AWS access key id in a string literal',
      content: `const awsKeyId = "${j('AK', 'IA', fake('aws', 16, UP))}";\nmodule.exports = { awsKeyId };\n`, expected: [{ line: 1, kind: 'secret' }] },
    { id: 'stripe-ts', file: 'src/billing.ts', why: 'Stripe live secret key in TypeScript',
      content: `type Cfg = { key: string };\nexport const cfg: Cfg = { key: "x" };\nexport const stripeKey: string = "${j('sk_', 'live_', fake('stripe', 28))}";\n`, expected: [{ line: 3, kind: 'secret' }] },
    { id: 'github-py', file: 'scripts/deploy.py', why: 'GitHub PAT in Python',
      content: `import os\nTOKEN = "${j('gh', 'p_', fake('ghp', 36))}"\nprint(len(TOKEN))\n`, expected: [{ line: 2, kind: 'secret' }] },
    { id: 'anthropic-env', file: 'config/.env.production', why: 'Anthropic key in a committed env file',
      content: `NODE_ENV=production\nANTHROPIC_API_KEY=${j('sk-', 'ant-', 'api03-', fake('ant', 40))}\n`, expected: [{ line: 2, kind: 'secret' }] },
    { id: 'db-uri-yaml', file: 'deploy/values.yaml', why: 'database URL with inline password',
      content: `service:\n  name: api\n  db: ${j('postgres', '://admin:', fake('dbpw', 14), '@db.internal:5432/app')}\n`, expected: [{ line: 3, kind: 'secret' }] },
    { id: 'pem', file: 'keys/server.pem', why: 'PEM private key block',
      content: `${j('-----BEGIN ', 'RSA PRIVATE', ' KEY-----')}\n${fake('pem', 64)}\n${j('-----END ', 'RSA PRIVATE', ' KEY-----')}\n`, expected: [{ line: 1, kind: 'secret' }] },
    { id: 'concat-split', file: 'src/split.js', why: 'Stripe key split across string concatenation (the AST resolver joins it)',
      content: `const head = 1;\nconst key = "${j('sk_', 'live_')}" + "${fake('split', 28)}";\nmodule.exports = { key, head };\n`, expected: [{ line: 2, kind: 'secret' }] },
    { id: 'template-split', file: 'src/template.js', why: 'Anthropic key built in a template literal (the AST resolver joins it)',
      content: `const k = \`${j('sk-', 'ant-')}\${"api03"}-${fake('tpl', 30)}\`;\nmodule.exports = k;\n`, expected: [{ line: 1, kind: 'secret' }] },
    { id: 'client-direct', file: 'app/pay/Checkout.tsx', why: "server env read in a 'use client' component",
      content: `'use client';\nexport default function Checkout() {\n  const k = process.env.STRIPE_SECRET_KEY;\n  return <div>{k ? 'ok' : 'no'}</div>;\n}\n`, expected: [{ line: 3, kind: 'boundary' }] },
    { id: 'client-destructure', file: 'app/admin/Panel.jsx', why: "server env destructured in a 'use client' component (AST only)",
      content: `"use client";\nconst { DATABASE_URL } = process.env;\nexport default function Panel() { return <p>{String(Boolean(DATABASE_URL))}</p>; }\n`, expected: [{ line: 2, kind: 'boundary' }] },
    { id: 'client-computed', file: 'app/feature/Flag.js', why: "computed process.env[name] in a 'use client' file (AST only)",
      content: `'use client';\nexport function flag(name) {\n  return process.env[name];\n}\n`, expected: [{ line: 3, kind: 'boundary' }] },
    { id: 'comment-token', file: 'src/notes.js', why: 'a real-shaped key left in a code comment',
      content: `// old key, rotate me: ${j('gh', 'p_', fake('cmt', 36))}\nmodule.exports = 1;\n`, expected: [{ line: 1, kind: 'secret' }] },
    // negatives
    { id: 'neg-placeholder', file: 'src/example.js', why: 'placeholder value', content: `module.exports = { apiKey: "your_api_key" };\n`, expected: [] },
    { id: 'neg-public-env', file: 'app/Public.tsx', why: 'NEXT_PUBLIC_ env in client is allowed',
      content: `'use client';\nexport const url = process.env.NEXT_PUBLIC_API_URL;\n`, expected: [] },
    { id: 'neg-server-env', file: 'app/api/route.ts', why: 'server-only env read (no client boundary)',
      content: `export async function GET() {\n  return Response.json({ ok: Boolean(process.env.STRIPE_SECRET_KEY) });\n}\n`, expected: [] },
    { id: 'neg-env-example', file: '.env.example', why: 'example env with empty values', content: `STRIPE_SECRET_KEY=\nANTHROPIC_API_KEY=changeme\n`, expected: [] },
    { id: 'neg-docs', file: 'README.md', why: 'docs mentioning key names only', content: `Set STRIPE_SECRET_KEY and ANTHROPIC_API_KEY in your shell.\n`, expected: [] },
    { id: 'neg-hash', file: 'src/hash.js', why: 'a sha256 constant is not a secret',
      content: `export const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";\n`, expected: [] },
  ];
}

function writeFixtures(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  const list = cases();
  for (const c of list) {
    const p = path.join(dir, c.file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c.content);
  }
  fs.writeFileSync(path.join(dir, '.sentry-schema.json'), JSON.stringify({ schemas: {} }));
  return list;
}

module.exports = { FIXTURE_VERSION, cases, writeFixtures };
