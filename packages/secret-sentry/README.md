# Secret Sentry

Finds keys and passwords left in your code before you commit it. By [XORAS](https://xoras.live).
It runs the [`xoras-sentry`](https://www.npmjs.com/package/xoras-sentry) scanner.

```bash
npx @xorasprime/secret-sentry .
```

Update from 1.0.1 or older: those installed an old scanner that missed many keys, and that deleted
files with "audit" or "report" in their name from the folder it scanned.
