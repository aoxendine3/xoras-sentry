#!/usr/bin/env node
'use strict';
// Secret Sentry was the first XORAS scanner. It is now Xoras Sentry; this name stays so old installs keep working.
// The notice goes to stderr, so piped or JSON output is untouched.
if (!process.env.SECRET_SENTRY_QUIET) {
  process.stderr.write(
    'Heads up: Secret Sentry goes by Xoras Sentry now. Same scanner, and this command keeps working.\n' +
    'Want the new name and the updates? npm install -g xoras-sentry\n\n'
  );
}
require('xoras-sentry/bin/xoras-sentry.cjs').runCli();
