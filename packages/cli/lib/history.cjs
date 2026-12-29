// The CLI's history audit is the core one: every commit on every ref, no limit,
// gitleaks' rule pack plus Sentry's own patterns. (This file used to run its own
// `git log -p -n 100` on the current branch only.)
module.exports = require('../../core/src/history.cjs');
