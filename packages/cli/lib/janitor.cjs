const fs = require('fs');
const path = require('path');

/**
 * Cleanup transient sentry-owned snapshot files (never deletes arbitrary user files).
 */
async function runJanitor(targetDir) {
    const findings = [];
    try {
        const files = fs.readdirSync(targetDir);
        files.forEach(file => {
            if (/^snapshot-\d+\.json$/.test(file)) {
                fs.unlinkSync(path.join(targetDir, file));
                findings.push(`[JANITOR] Pruned sentry snapshot: ${file}`);
            }
        });
    } catch (_e) {
        // Non-fatal cleanup error
    }
    return findings;
}

module.exports = { runJanitor };
