/**
 * XORAS Sentry // GitHub Action & Node Boundary Gate
 * Evaluates Pull Request diffs or filesets against deterministic boundary rules
 * and mints an immutable Boundary Certificate JSON.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RULEPACK_ID = "SOV-RULEPACK-2026.1.0";
const RULEPACK_VERSION = "1.0.0";

function getSigningKey() {
  const key = process.env.XORAS_BOUNDARY_SIGNING_KEY;
  if (!key || typeof key !== 'string' || key.trim().length < 16) {
    throw new Error(
      "FAIL-CLOSED: XORAS_BOUNDARY_SIGNING_KEY (min 16 chars) is required; hardcoded fallback salts are disabled."
    );
  }
  return key;
}

function scanContent(content) {
  const findings = [];
  if (!content) return findings;

  const lines = content.split('\n');
  let isClient = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const trimmed = lines[idx].trim();

    // Ignore comments
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      continue;
    }

    if (trimmed.includes("'use client'") || trimmed.includes('"use client"')) {
      isClient = true;
    }

    // Rule 1: Client Boundary Secret Access (CWE-522)
    if (isClient && trimmed.includes('process.env.') && (trimmed.includes('SECRET') || trimmed.includes('KEY')) && !trimmed.includes('NEXT_PUBLIC_')) {
      findings.push({
        rule_id: 'RULE_NEXTJS_CLIENT_BOUNDARY_LEAK',
        cwe: 'CWE-522',
        line: lineNum,
        snippet: trimmed,
        description: "Private server environment variable evaluated inside client component ('use client'). Must use server action or NEXT_PUBLIC_ prefix.",
        remediation: "Move database or payment secrets to server-side Route Handlers or Server Actions."
      });
    }

    // Rule 2: Dynamic Template Literal Evasion (CWE-798)
    if (trimmed.includes('process.env[`') || trimmed.includes('process.env["`') || (trimmed.includes('process.env[') && (trimmed.includes('${') || trimmed.includes('+')))) {
      findings.push({
        rule_id: 'RULE_DYNAMIC_TEMPLATE_EVASION',
        cwe: 'CWE-798',
        line: lineNum,
        snippet: trimmed,
        description: "Dynamic template literal or concatenation indexing process.env evades basic static member regex checks.",
        remediation: "Use static, declared environment variable references verified by an explicit schema."
      });
    }

    // Rule 3: Dynamic Eval (CWE-95)
    if (/\beval\s*\(/.test(trimmed) || /\bnew\s+Function\s*\(/.test(trimmed)) {
      findings.push({
        rule_id: 'RULE_DISALLOWED_DYNAMIC_EVAL',
        cwe: 'CWE-95',
        line: lineNum,
        snippet: trimmed,
        description: "Direct invocation of eval() or new Function() allows arbitrary code execution in runtime context.",
        remediation: "Replace dynamic eval with an AST-parsed mathematical parser or safe JSON parsing."
      });
    }

    // Rule 4: Unsequenced SHM write (CWE-362)
    if (trimmed.includes('atomic_fetch_add') && trimmed.includes('tail') && !content.includes('head')) {
      findings.push({
        rule_id: 'RULE_UNSEQUENCED_SHM_WRITE',
        cwe: 'CWE-362',
        line: lineNum,
        snippet: trimmed,
        description: "Unbounded producer ring buffer increment without consumer head backpressure check leads to torn reads.",
        remediation: "Assert (tail - head < BUFFER_CAPACITY) before claiming buffer slot."
      });
    }

    // Rule 5: Non-Owner CAS Mutation (CWE-285)
    if (trimmed.includes('writer:') && (trimmed.includes('rogue') || trimmed.includes('unauthorized') || trimmed.includes('untrusted'))) {
      findings.push({
        rule_id: 'RULE_SINGLE_WRITER_OWNER_MUTATION',
        cwe: 'CWE-285',
        line: lineNum,
        snippet: trimmed,
        description: "Actor is not designated owner of key under single-writer constitutional governance.",
        remediation: "Route state mutations strictly through the certified owner agent context."
      });
    }
  }

  return findings;
}

function canonicalJsonString(obj) {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map(canonicalJsonString).join(',') + ']';
  }
  const keys = Object.keys(obj).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJsonString(obj[k])).join(',') + '}';
}

function mintCertificate(content, authorSeat, targetArtifact, precomputedFindings = null) {
  const filesetHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  const findings = Array.isArray(precomputedFindings) ? precomputedFindings : scanContent(content);
  const totalFindings = findings.length;
  const verdict = totalFindings === 0 ? "PASS" : "FAIL";
  const timestampUnixNs = Date.now() * 1000000;
  const certId = "CERT-BOUND-" + crypto.createHash('sha256').update(`${filesetHash}:${timestampUnixNs}`).digest('hex').slice(0, 12).toUpperCase();

  const subjects = [
    {
      path: targetArtifact,
      sha256: filesetHash
    }
  ];

  const signablePayload = {
    certificate_id: certId,
    schema: "xoras.boundary_cert.v1",
    rulepack_id: RULEPACK_ID,
    rulepack_version: RULEPACK_VERSION,
    engine_id: "xoras-sentry",
    engine_version: "1.2.2",
    timestamp_unix_ns: timestampUnixNs,
    author_seat: authorSeat,
    subjects: subjects,
    verdict: verdict,
    finding_count: totalFindings,
    findings: findings,
    key_id: "local-hmac-1",
    alg: "HMAC-SHA256"
  };

  const canonicalBytes = canonicalJsonString(signablePayload);
  const signature = crypto.createHmac('sha256', getSigningKey()).update(canonicalBytes).digest('hex');

  return {
    ...signablePayload,
    signature: signature,
    // backwards compatibility fields
    target_artifact: targetArtifact,
    fileset_hash: filesetHash,
    total_findings: totalFindings,
    timestamp_ns: timestampUnixNs,
    signature_seal: signature
  };
}

function verifyCertificate(cert, content) {
  if (!cert) return { valid: false, reason: "CERT_NULL" };
  const sig = cert.signature || cert.signature_seal;
  if (!sig) return { valid: false, reason: "SIGNATURE_MISSING" };

  const signable = {
    certificate_id: cert.certificate_id,
    schema: cert.schema || "xoras.boundary_cert.v1",
    rulepack_id: cert.rulepack_id,
    rulepack_version: cert.rulepack_version || cert.version || "1.0.0",
    engine_id: cert.engine_id || "xoras-sentry",
    engine_version: cert.engine_version || "1.2.2",
    timestamp_unix_ns: cert.timestamp_unix_ns || cert.timestamp_ns || 0,
    author_seat: cert.author_seat,
    subjects: cert.subjects || [{ path: cert.target_artifact || "", sha256: cert.fileset_hash || "" }],
    verdict: cert.verdict,
    finding_count: cert.finding_count !== undefined ? cert.finding_count : (cert.total_findings || 0),
    findings: cert.findings || [],
    key_id: cert.key_id || "local-hmac-1",
    alg: cert.alg || "HMAC-SHA256"
  };

  const expectedSig = crypto.createHmac('sha256', getSigningKey()).update(canonicalJsonString(signable)).digest('hex');
  const sigBuf = Buffer.from(String(sig), 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: "SIGNATURE_MISMATCH" };
  }

  if (content !== undefined && content !== null) {
    const actualHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    const subjectHash = (cert.subjects && cert.subjects[0]) ? cert.subjects[0].sha256 : cert.fileset_hash;
    if (actualHash !== subjectHash) return { valid: false, reason: "CONTENT_HASH_MISMATCH" };
  }

  return { valid: true, reason: "VERIFIED_VALID" };
}

module.exports = {
  scanContent,
  mintCertificate,
  verifyCertificate
};

// CLI entrypoint if executed directly
if (require.main === module) {
  const targetFile = process.argv[2] || 'apps/web';
  const authorSeat = process.argv[3] || 'GITHUB_ACTIONS_RUNNER';
  const outFile = process.argv[4] || 'boundary_certificate.json';

  if (!fs.existsSync(targetFile)) {
    console.error(`[XORAS SENTRY] ❌ Rejection: target path does not exist: ${targetFile}`);
    process.exit(1);
  }

  let codeContent = '';
  const aggregatedFindings = [];
  const rootStat = fs.lstatSync(targetFile);
  if (rootStat.isSymbolicLink()) {
    console.error(`[XORAS SENTRY] ❌ Rejection: symlink target blocked: ${targetFile}`);
    process.exit(1);
  }
  if (rootStat.isFile()) {
    codeContent = fs.readFileSync(targetFile, 'utf8');
    aggregatedFindings.push(...scanContent(codeContent));
  } else {
    const MAX_DEPTH = 20;
    const walk = (dir, depth = 0) => {
      if (depth > MAX_DEPTH) return;
      const list = fs.readdirSync(dir);
      list.forEach(file => {
        const full = path.join(dir, file);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) return;
        if (st.isDirectory() && file !== 'node_modules' && file !== '.next' && file !== '.git') {
          walk(full, depth + 1);
        } else if (st.isFile() && /\.(js|jsx|ts|tsx)$/.test(file)) {
          const fc = fs.readFileSync(full, 'utf8');
          codeContent += fc + '\n';
          for (const f of scanContent(fc)) {
            aggregatedFindings.push({ ...f, file: path.relative(targetFile, full) || file });
          }
        }
      });
    };
    walk(targetFile, 0);
  }

  const certificate = mintCertificate(codeContent, authorSeat, targetFile, aggregatedFindings);
  const verifyRes = verifyCertificate(certificate, codeContent);
  fs.writeFileSync(outFile, JSON.stringify(certificate, null, 2), 'utf8');
  console.log(`[XORAS SENTRY] Boundary Certificate generated: ${certificate.certificate_id} -> ${certificate.verdict} (Verified: ${verifyRes.valid})`);
  if (certificate.verdict !== 'PASS' || !verifyRes.valid) {
    console.error(`[XORAS SENTRY] ❌ Rejection: ${certificate.finding_count} boundary violation(s) found (status: ${verifyRes.reason}).`);
    process.exit(1);
  } else {
    console.log(`[XORAS SENTRY] ✅ Pass: 0 boundary violations (Cryptographically sealed).`);
    process.exit(0);
  }
}
