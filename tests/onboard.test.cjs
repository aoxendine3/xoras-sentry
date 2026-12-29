'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { scanSystem, buildRecommendations, formatOnboarding } = require('../packages/core/src/onboard.cjs');

test('onboard scans host and recommends matching options for xoras-sentry repo', () => {
    const repoDir = path.resolve(__dirname, '..');
    const scan = scanSystem(repoDir);
    assert.ok(scan.host.totalMemGb > 0);
    assert.equal(scan.project.hasPackageJson, true);
    assert.equal(scan.project.hasGit, true);

    const plan = buildRecommendations(scan);
    assert.equal(plan.options.length, 7);
    const cli = plan.options.find((o) => o.id === 'cli_instant');
    assert.equal(cli.recommended, true);
    const text = formatOnboarding(plan);
    assert.match(text, /XORAS SENTRY \/\/ SYSTEM SCAN & PACKAGING ONBOARDING/);
    assert.match(text, /\[RECOMMENDED\]/);
});
