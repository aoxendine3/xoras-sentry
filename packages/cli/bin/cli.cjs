#!/usr/bin/env node
'use strict';
// A thin wrapper: every scan is done by the xoras-sentry package. In this repository it is three
// folders up; installed from npm it is a dependency.
const path = require('path');
const load = () => {
    try { return require('xoras-sentry/bin/xoras-sentry.cjs'); } catch (e) {
        if (e.code !== 'MODULE_NOT_FOUND' || !/xoras-sentry\/bin/.test(e.message)) throw e;
        return require(path.resolve(__dirname, '../../../bin/xoras-sentry.cjs'));
    }
};
load().runCli();
