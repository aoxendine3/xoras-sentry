const crypto = require('crypto');

/**
 * XORAS Principal Signer
 * Provides HMAC-SHA256 signatures and timing-safe verification for audit reports.
 */
class PrincipalSigner {
    constructor(secret = process.env.XORAS_PRINCIPAL_SECRET) {
        if (!secret || typeof secret !== 'string' || secret.trim().length < 16) {
            throw new Error(
                'FAIL-CLOSED: XORAS_PRINCIPAL_SECRET (min 16 chars) is required; hardcoded fallback secrets are disabled.'
            );
        }
        this.secret = secret;
    }

    sign(payload) {
        const header = { alg: 'HS256', typ: 'XORAS-AUDIT' };
        const encodedHeader = this.base64UrlEncode(JSON.stringify(header));
        const encodedPayload = this.base64UrlEncode(JSON.stringify(payload));

        const hmac = crypto.createHmac('sha256', this.secret);
        hmac.update(`${encodedHeader}.${encodedPayload}`);
        const signature = hmac.digest('base64url');

        return `${encodedHeader}.${encodedPayload}.${signature}`;
    }

    verify(token) {
        if (typeof token !== 'string') return false;
        const parts = token.split('.');
        if (parts.length !== 3) return false;
        const [headerB64, payloadB64, signature] = parts;
        if (!headerB64 || !payloadB64 || !signature) return false;

        try {
            const headerObj = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
            if (!headerObj || headerObj.alg !== 'HS256') return false;
        } catch (_e) {
            return false;
        }

        const hmac = crypto.createHmac('sha256', this.secret);
        hmac.update(`${headerB64}.${payloadB64}`);
        const expectedSignature = hmac.digest('base64url');

        const sigBuf = Buffer.from(signature, 'utf8');
        const expBuf = Buffer.from(expectedSignature, 'utf8');
        if (sigBuf.length !== expBuf.length) return false;
        return crypto.timingSafeEqual(sigBuf, expBuf);
    }

    base64UrlEncode(str) {
        return Buffer.from(str).toString('base64url');
    }
}

module.exports = PrincipalSigner;
