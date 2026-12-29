// Xoras Sentry: a native window around the local Sentry screens.
// Starts the bundled scanner in app mode, waits for its local address,
// shows it in a WebKit window, and stops the scanner when the window closes.
import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var child: Process?
    var stdinPipe = Pipe()
    var origin: String = ""

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 780),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Xoras Sentry"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(red: 0.043, green: 0.059, blue: 0.078, alpha: 1)
        window.minSize = NSSize(width: 720, height: 560)
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("XorasSentryMain")
        window.delegate = self
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        startScanner()
    }

    func startScanner() {
        guard let bin = Bundle.main.url(forResource: "xoras-sentry", withExtension: nil) else { fail("The scanner is missing from the app. Download Xoras Sentry again."); return }
        let p = Process()
        p.executableURL = bin
        p.arguments = ["--app"]
        p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        let out = Pipe()
        p.standardOutput = out
        p.standardInput = stdinPipe   // the scanner quits when this pipe closes
        p.standardError = FileHandle.nullDevice
        var buffer = ""
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            if data.isEmpty { h.readabilityHandler = nil; return }
            buffer += String(decoding: data, as: UTF8.self)
            if let line = buffer.split(separator: "\n").first(where: { $0.hasPrefix("XORAS_SENTRY_URL ") }) {
                h.readabilityHandler = nil
                let s = String(line.dropFirst("XORAS_SENTRY_URL ".count)).trimmingCharacters(in: .whitespaces)
                DispatchQueue.main.async { self?.open(s) }
            }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                if self?.window.isVisible == true && proc.terminationReason == .uncaughtSignal { self?.fail("The scanner stopped unexpectedly. Quit and open Xoras Sentry again.") }
            }
        }
        do { try p.run(); child = p } catch { fail("The scanner could not start: \(error.localizedDescription)") }
    }

    func open(_ s: String) {
        guard let u = URL(string: s), u.host == "127.0.0.1" else { fail("The scanner gave an address we do not trust."); return }
        origin = "\(u.scheme!)://\(u.host!):\(u.port!)"
        web.load(URLRequest(url: u))
    }

    // Only the local Sentry screens load in the window; any other link opens in the browser.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = a.request.url else { decisionHandler(.cancel); return }
        if u.absoluteString.hasPrefix(origin + "/") || u.absoluteString == origin || u.scheme == "about" { decisionHandler(.allow); return }
        if u.scheme == "https" { NSWorkspace.shared.open(u) }
        decisionHandler(.cancel)
    }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url, u.scheme == "https" { NSWorkspace.shared.open(u) }
        return nil
    }

    func fail(_ msg: String) {
        let esc = msg.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        web.loadHTMLString("<body style='background:#0b0f14;color:#e6edf3;font:15px -apple-system;padding:48px'><h2>Xoras Sentry</h2><p>\(esc)</p></body>", baseURL: nil)
    }

    func stopScanner() {
        try? stdinPipe.fileHandleForWriting.close()
        if let p = child, p.isRunning { p.terminate() }
    }

    func windowWillClose(_ n: Notification) { stopScanner(); NSApp.terminate(nil) }
    func applicationWillTerminate(_ n: Notification) { stopScanner() }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Xoras Sentry", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Xoras Sentry", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Xoras Sentry", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Reload", action: #selector(WKWebView.reload(_:)), keyEquivalent: "r")
        winItem.submenu = win
        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
