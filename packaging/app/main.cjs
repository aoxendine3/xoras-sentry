'use strict';
/**
 * One entry for the packaged Xoras Sentry: `--app` opens the setup and results
 * screens; `--cc-worker <kind> <folder>` runs one Command Center report (the app
 * starts these itself); anything else is the normal command line.
 */
const args = process.argv.slice(2);
if (args[0] === '--app') {
    const { createServer } = require('./server.cjs');
    const { openBrowser, openWindow } = require('./platform.cjs');
    const { VERSION } = require('../../bin/xoras-sentry.cjs');
    const s = createServer({ version: VERSION });
    s.listen().then((url) => {
        // The window shell reads this line; in a browser, open it yourself.
        process.stdout.write(`XORAS_SENTRY_URL ${url}\n`);
        if (args.includes('--window')) openWindow(url).then((closed) => { if (closed) quit(); else quitWhenIdle(); });
        if (args.includes('--open') && process.env.XORAS_SENTRY_NO_OPEN !== '1') openBrowser(url);
    });
    // Quitting stops every scan and report still running (each runs in its own process group),
    // so nothing is left reading files after the window is gone.
    let quitting = false;
    const quit = () => {
        if (quitting) return;
        quitting = true;
        s.stopAll();
        setTimeout(() => process.exit(0), 300);
    };
    // Shown in the ordinary browser there is no window to watch, so stop after two quiet hours.
    const quitWhenIdle = () => {
        let last = Date.now();
        s.server.on('request', () => { last = Date.now(); });
        setInterval(() => { if (Date.now() - last > 7200000) quit(); }, 60000);
    };
    // When hosted inside the macOS Swift WKWebView wrapper (no --open flag), stdin is kept
    // open by the parent window so EOF signals window close. Under standalone --open launches
    // (Linux .desktop Terminal=false, Windows shortcuts), stdin may be /dev/null and must not
    // immediately terminate the server.
    if (!args.includes('--open') && !args.includes('--window')) {
        process.stdin.on('end', quit);
        process.stdin.on('error', quit);
        process.stdin.resume();
    }
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, quit);
} else if (args[0] === '--cc-worker') {
    // Same as lab/cc-worker.cjs, inside the one binary.
    const cc = require('../../lab/command.cjs');
    const FN = { scan: cc.scanReport, history: cc.historyReport, ci: cc.ciReport };
    const [kind, target] = args.slice(1);
    (async () => {
        if (!FN[kind]) throw new Error(`unknown report: ${kind}`);
        process.stdout.write(JSON.stringify(await FN[kind](target)));
    })().catch((e) => { process.stdout.write(JSON.stringify({ error: String((e && e.message) || e) })); process.exitCode = 2; });
} else {
    const { runCli } = require('../../bin/xoras-sentry.cjs');
    runCli().catch((e) => {
        console.error(`\n\x1b[31m\x1b[1m[FAIL-CLOSED FATAL ERROR] ${e.message}\x1b[0m`);
        process.exit(1);
    });
}
