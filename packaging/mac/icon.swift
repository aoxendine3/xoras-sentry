// Draws the Xoras Sentry app icon (a shield with a check) at every size macOS asks for.
import Cocoa
let out = CommandLine.arguments[1]
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
for (name, px) in [("16x16",16),("16x16@2x",32),("32x32",32),("32x32@2x",64),("128x128",128),("128x128@2x",256),("256x256",256),("256x256@2x",512),("512x512",512),("512x512@2x",1024)] {
    let s = CGFloat(px)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let inset = s * 0.1, r = s * 0.2
    let bg = NSBezierPath(roundedRect: NSRect(x: inset, y: inset, width: s - 2*inset, height: s - 2*inset), xRadius: r, yRadius: r)
    NSGradient(starting: NSColor(red: 0.08, green: 0.11, blue: 0.15, alpha: 1), ending: NSColor(red: 0.03, green: 0.05, blue: 0.07, alpha: 1))!.draw(in: bg, angle: -90)
    let u = s / 32
    func p(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x * u, y: s - y * u) }
    let shield = NSBezierPath()
    shield.move(to: p(16, 6)); shield.line(to: p(8, 9.3)); shield.line(to: p(8, 15))
    shield.curve(to: p(16, 26), controlPoint1: p(8, 20), controlPoint2: p(11.5, 24.5))
    shield.curve(to: p(24, 15), controlPoint1: p(20.5, 24.5), controlPoint2: p(24, 20))
    shield.line(to: p(24, 9.3)); shield.close()
    NSColor(red: 0.20, green: 0.83, blue: 0.60, alpha: 0.18).setFill(); shield.fill()
    NSColor(red: 0.20, green: 0.83, blue: 0.60, alpha: 1).setStroke(); shield.lineWidth = 1.4 * u; shield.lineJoinStyle = .round; shield.stroke()
    let tick = NSBezierPath(); tick.move(to: p(12.3, 16)); tick.line(to: p(15, 18.8)); tick.line(to: p(20, 12.8))
    tick.lineWidth = 1.8 * u; tick.lineCapStyle = .round; tick.lineJoinStyle = .round; tick.stroke()
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/icon_\(name).png"))
}
