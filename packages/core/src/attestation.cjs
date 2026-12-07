const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Machine attestation for scan results.
 *
 * Scan results are signed with an Ed25519 key that lives in the user's home folder
 * (~/.xoras-sentry, or $XORAS_SENTRY_HOME), never inside the scanned project, so the
 * key cannot be committed by accident. The public key travels inside every attestation,
 * and its fingerprint is printed so a reviewer can pin it.
 */
function keyDir() {
    return process.env.XORAS_SENTRY_HOME || path.join(os.homedir(), '.xoras-sentry');
}

function loadOrCreateKey() {
    const dir = keyDir();
    const privPath = path.join(dir, 'attestation_ed25519.pem');
    const pubPath = privPath + '.pub';
    if (!fs.existsSync(privPath)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519', {
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
        });
        fs.writeFileSync(privPath, privateKey, { mode: 0o600 });
        fs.writeFileSync(pubPath, publicKey, { mode: 0o644 });
    }
    return {
        privateKey: crypto.createPrivateKey(fs.readFileSync(privPath, 'utf8')),
        publicKeyPem: fs.readFileSync(pubPath, 'utf8'),
        privPath
    };
}

/** Deterministic JSON: object keys sorted at every level. */
function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
    }
    return JSON.stringify(value === undefined ? null : value);
}

function fingerprint(publicKeyPem) {
    const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
    return 'SHA256:' + crypto.createHash('sha256').update(der).digest('base64').replace(/=+$/, '');
}

function signArtifact(data) {
    const { privateKey, publicKeyPem } = loadOrCreateKey();
    const payload = { artifact: data, timestamp: new Date().toISOString(), agent: 'XORAS_ATTESTATION_V2', alg: 'Ed25519' };
    const signature = crypto.sign(null, Buffer.from(canonical(payload)), privateKey).toString('base64');
    return { ...payload, publicKey: publicKeyPem, keyFingerprint: fingerprint(publicKeyPem), signature };
}

/**
 * Check an attestation's signature. Pass trustedFingerprint to also require a specific key.
 * Returns { valid, reason, keyFingerprint }.
 */
function verifyArtifact(attestation, trustedFingerprint) {
    try {
        if (!attestation || attestation.alg !== 'Ed25519' || !attestation.signature || !attestation.publicKey) {
            return { valid: false, reason: 'Not a v2 Ed25519 attestation' };
        }
        const { signature, publicKey, keyFingerprint, ...payload } = attestation;
        const fp = fingerprint(publicKey);
        if (keyFingerprint && keyFingerprint !== fp) return { valid: false, reason: 'Fingerprint does not match the embedded key', keyFingerprint: fp };
        if (trustedFingerprint && trustedFingerprint !== fp) return { valid: false, reason: `Signed by an untrusted key (${fp})`, keyFingerprint: fp };
        const ok = crypto.verify(null, Buffer.from(canonical(payload)), crypto.createPublicKey(publicKey), Buffer.from(signature, 'base64'));
        return ok ? { valid: true, keyFingerprint: fp } : { valid: false, reason: 'Signature does not match the contents', keyFingerprint: fp };
    } catch (err) {
        return { valid: false, reason: `Unreadable attestation: ${err.message}` };
    }
}

module.exports = { signArtifact, verifyArtifact, canonical, fingerprint, keyDir };
