# Secret Sentry has a new name: Xoras Sentry

Hey, thanks for stopping by.

Secret Sentry was the first scanner we made. It had one job: catch the API key or password you
forgot was sitting in your code, before it went out with your next commit. We've all done it.
It's the 2 a.m. push you regret by morning.

People kept using it, so we kept working on it, and somewhere along the way it outgrew its name.
It's called [**Xoras Sentry**](https://www.npmjs.com/package/xoras-sentry) now. Same idea, same
job, just better at it.

If you'd like the new name:

```bash
npm install -g xoras-sentry
xoras-sentry .
```

Or try it once without installing anything:

```bash
npx xoras-sentry .
```

## Do I have to switch?

No. Nothing breaks. Since version 1.0.2 this package has been running the Xoras Sentry scanner
under the hood, and it still does. `npx @xorasprime/secret-sentry .` works just like it always
has. You'll see one short line at the top pointing to the new name. If that bugs you, set
`SECRET_SENTRY_QUIET=1` and it goes away.

We'd just rather you got the updates. Anything new we build (better secret checks, checks on
GitHub workflows, checks on AI agent files like `SKILL.md`) goes into Xoras Sentry. This package
will stay put as it is.

## On 1.0.1 or older? Please update.

We got those early versions wrong. They missed a lot of keys, and they could delete files with
"audit" or "report" in the name from the folder they scanned. We're sorry about that. Update
this package, or better yet, move over to `xoras-sentry`.

## Say hello

Found a bug, have an idea, or just want to tell us how it went? Open an issue at
https://github.com/aoxendine3/xoras-sentry. We read every one.
