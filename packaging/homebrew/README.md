# Homebrew formula (local only)

`xoras-sentry.rb` installs the published npm package `xoras-sentry` 2.1.0 through Homebrew.
It is pinned to that one tarball and its sha256; the package has no dependencies.

We have not published a tap. To try it on this Mac:

```bash
brew tap-new --no-git xoras/local
cp packaging/homebrew/xoras-sentry.rb "$(brew --repository)/Library/Taps/xoras/homebrew-local/Formula/"
brew trust --formula xoras/local/xoras-sentry
HOMEBREW_NO_AUTO_UPDATE=1 brew install xoras/local/xoras-sentry
brew test xoras/local/xoras-sentry
```

Things to know before trying it:

- The formula needs Homebrew's `node`. If that `node` is out of date, `brew install` upgrades it
  and its libraries first (on 2026-12-22 that took node 26.5.0 to 26.15.1). Run
  `brew outdated node` first to see whether it will.
- Homebrew 7 loads formulae from a local tap only after `brew trust`.
- If `xoras-sentry` is already installed with `npm -g`, Homebrew installs it but does not link
  over that copy, and `brew test` then refuses to run ("not linked"). Run the same checks by hand
  with `$(brew --cellar)/xoras-sentry/2.0.0/bin/xoras-sentry`.

To remove: `brew uninstall xoras-sentry`, `brew untrust --formula xoras/local/xoras-sentry`, then
`brew untap xoras/local`.

For a new release: change `url` to the new tarball, and set `sha256` to
`curl -sL <url> | shasum -a 256`.
