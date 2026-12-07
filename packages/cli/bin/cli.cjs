#!/usr/bin/env node
const path = require('path');
const { runCli } = require(path.resolve(__dirname, '../../../bin/xoras-sentry.cjs'));
runCli().catch(e => {
    console.error(`\n\x1b[31m\x1b[1m[FAIL-CLOSED FATAL ERROR] ${e.message}\x1b[0m`);
    process.exit(1);
});
