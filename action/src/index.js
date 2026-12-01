const core = require('@actions/core');
const { execFileSync } = require('child_process');
const path = require('path');
const OIDCSigner = require('./lib/oidc_signer');

/**
 * XORAS Governance Action
 * Automated CI release integrity with optional OIDC attestation.
 */
async function run() {
    try {
        console.log('XORAS: Initiating Release Integrity Check...');

        const oidc = new OIDCSigner();
        const token = await oidc.acquireToken();

        console.log('XORAS: Executing Scoped-Audit...');
        const auditScript = path.join(__dirname, '../../scripts/local_audit.cjs');
        const args = [auditScript];
        if (token) {
            args.push(`--oidc-token=${token}`);
        }

        try {
            execFileSync(process.execPath, args, { stdio: 'inherit' });
            console.log('XORAS: Integrity Audit Passed.');
        } catch (_error) {
            core.setFailed('XORAS: Release Integrity Violation Detected.');
        }
    } catch (error) {
        core.setFailed(`XORAS: Execution Failure - ${error.message}`);
    }
}

run();
