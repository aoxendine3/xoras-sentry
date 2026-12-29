# Xoras Sentry for VS Code

Underlines keys, tokens and passwords in your code as you type, so they never reach a commit.

- Uses Sentry's own checks and all 222 rules gitleaks uses.
- Runs on your computer only. It never sends your code anywhere, and it never shows a key's value: only where it is and what kind it looks like.
- Turn it off with the setting **Xoras Sentry: Enable**, or run **Xoras Sentry: Check this file for keys** from the Command Palette.

When you find a real key: move it to an environment variable or a secret store, and if it was ever committed, cancel it and make a new one where it came from.

The Xoras Sentry app and the `xoras-sentry` command line scan whole projects and their full git history.
