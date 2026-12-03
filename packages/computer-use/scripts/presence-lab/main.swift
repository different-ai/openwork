import AppKit

// Drives the agent's on-desktop presence (outline, cursor, pill) and checks where macOS stacks it,
// without the OpenWork desktop or a signed helper. It never activates an app or raises your
// windows: it stacks two windows of its own, which you cannot see or click, placed off screen,
// so you can keep working while it runs. Only the pill shows for a moment in the screen's corner.
//
//   packages/computer-use/scripts/presence-lab/run.sh
//
// Exits 1 when a check fails.

setbuf(stdout, nil)
let me = ProcessInfo.processInfo.processIdentifier

struct Listed { let id: CGWindowID; let pid: pid_t; let layer: Int }
func listed() -> [Listed] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.compactMap { info in
        guard let id = info[kCGWindowNumber as String] as? CGWindowID, let pid = info[kCGWindowOwnerPID as String] as? pid_t else { return nil }
        return Listed(id: id, pid: pid, layer: info[kCGWindowLayer as String] as? Int ?? 0)
    }
}

func settle(_ seconds: TimeInterval) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }

var failures = 0
func check(_ label: String, _ ok: Bool, _ detail: String = "") {
    print("\(ok ? "PASS" : "FAIL")  \(label)\(detail.isEmpty ? "" : "  (\(detail))")")
    if !ok { failures += 1 }
}

MainActor.assumeIsolated {
    SessionControls.embedded = true
    NSApplication.shared.setActivationPolicy(.accessory)

    /// A window that stands in for an app's: on screen for the window server, invisible, click-through
    /// and far outside every display, so presence drawn over it is out of sight too.
    func standIn(_ name: String) -> NSWindow {
        let window = NSWindow(contentRect: NSRect(x: -9000, y: -9000, width: 400, height: 300), styleMask: .borderless, backing: .buffered, defer: false)
        window.isOpaque = false; window.backgroundColor = .clear; window.alphaValue = 0.01
        window.ignoresMouseEvents = true; window.hasShadow = false; window.isReleasedWhenClosed = false
        window.title = name
        return window
    }
    let app = standIn("agent's window"), cover = standIn("your window")
    app.orderFrontRegardless()
    let appID = CGWindowID(app.windowNumber), coverID = CGWindowID(cover.windowNumber)
    let cursor = AgentCursor.shared

    var overlayID: CGWindowID = 0
    /// The pill: this process's window that is none of the others.
    func isPill(_ window: Listed) -> Bool { window.pid == me && ![appID, coverID, overlayID].contains(window.id) }
    func name(_ window: Listed) -> String {
        if window.id == appID { return "agent's window" }
        if window.id == coverID { return "your window" }
        if window.id == overlayID { return "overlay" }
        return isPill(window) ? "pill" : "other app"
    }
    /// Presence sits right above `anchor`: the overlay, then the pill on top. Allows two ticks to settle.
    func expectAbove(_ anchor: CGWindowID, _ label: String) async {
        var detail = ""
        for _ in 0..<3 {
            let order = listed()
            let overlay = order.firstIndex { $0.id == overlayID }
            guard let target = order.firstIndex(where: { $0.id == anchor }), let overlay else { detail = "not on screen"; await settle(PresenceStack.interval); continue }
            let pill = order.firstIndex(where: isPill)
            detail = order[max(0, target - 3)...target].map(name).joined(separator: " > ")
            if overlay == target - 1, pill == target - 2 { check(label, true, detail); return }
            await settle(PresenceStack.interval)
        }
        check(label, false, detail)
    }

    Task { @MainActor in
        let frame = CGRect(x: -9000, y: (NSScreen.screens.first?.frame.maxY ?? 0) + 9000 - 300, width: 400, height: 300)
        cursor.begin(windowFrame: frame, windowID: appID, appName: "Lab", purpose: "Checking presence")
        overlayID = cursor.passThroughWindows.first ?? 0
        await settle(0.5)
        await expectAbove(appID, "presence starts right above the window")

        // Your window comes in front of the agent's: it covers presence as it covers the window.
        cover.orderFrontRegardless()
        await settle(0.4)
        let order = listed()
        let front = order.firstIndex { $0.id == coverID }, overlay = order.firstIndex { $0.id == overlayID }
        check("your window in front covers presence", front != nil && overlay != nil && front! < overlay!)
        await expectAbove(appID, "presence stays right above the agent's window")

        // The agent's window comes forward: presence follows within a tick or two.
        app.order(.above, relativeTo: cover.windowNumber)
        await settle(PresenceStack.interval * 2.5)
        await expectAbove(appID, "presence follows the window when it comes forward")

        // A dialog over the window: presence rides above the dialog and still frames the window.
        cursor.retarget(windowFrame: frame, windowID: appID, anchor: coverID)
        cover.order(.above, relativeTo: app.windowNumber)
        await settle(0.3)
        await expectAbove(coverID, "presence rides above a dialog over the window")
        cursor.retarget(windowFrame: frame, windowID: appID, anchor: appID)
        app.order(.above, relativeTo: cover.windowNumber)

        // The window closed: presence leaves the screen; the pill stays in reach.
        app.orderOut(nil)
        await settle(0.3)
        var gone = listed()
        let closed = Date()
        while gone.contains(where: { $0.id == overlayID }), Date().timeIntervalSince(closed) < 1 { await settle(0.05); gone = listed() }
        check("a closed window takes presence off screen", !gone.contains { $0.id == overlayID },
            String(format: "%.2f s", Date().timeIntervalSince(closed) + 0.3))
        let pill = gone.first(where: isPill)
        check("the pill stays above every app window while the window is gone", pill?.layer == Int(CGWindowLevelForKey(.statusWindow)))

        // Back on screen.
        app.orderFrontRegardless()
        await settle(0.3)
        await expectAbove(appID, "presence comes back right above the window")

        cursor.end(finished: true)
        let ended = Date()
        while listed().contains(where: { $0.id == overlayID }), Date().timeIntervalSince(ended) < 4 { await settle(0.05) }
        let took = Date().timeIntervalSince(ended)
        check("presence leaves the screen when the session ends", took < 2, String(format: "%.2f s", took))
        print(failures == 0 ? "All checks passed." : "\(failures) check(s) failed.")
        exit(failures == 0 ? 0 : 1)
    }
}
NSApplication.shared.run()
