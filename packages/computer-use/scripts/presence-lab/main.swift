import AppKit

// Drives the agent's on-desktop presence (outline, cursor, pill) over a real app window, without
// the OpenWork desktop or a signed helper, and checks where macOS stacks it after each change.
//
//   packages/computer-use/scripts/presence-lab/run.sh [bundle id]   (default com.apple.TextEdit)
//
// The app needs a window open. The lab brings other apps forward and back for a few seconds;
// leave the mouse and keyboard alone meanwhile. Exits 1 when a check fails.

setbuf(stdout, nil)
let bundleID = CommandLine.arguments.dropFirst().first ?? "com.apple.TextEdit"
let me = ProcessInfo.processInfo.processIdentifier

struct Listed { let id: CGWindowID; let pid: pid_t; let layer: Int; let bounds: CGRect; let name: String }
func listed() -> [Listed] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.compactMap { info in
        guard let id = info[kCGWindowNumber as String] as? CGWindowID, let pid = info[kCGWindowOwnerPID as String] as? pid_t,
              let bounds = (info[kCGWindowBounds as String] as? NSDictionary).flatMap({ CGRect(dictionaryRepresentation: $0) }) else { return nil }
        return Listed(id: id, pid: pid, layer: info[kCGWindowLayer as String] as? Int ?? 0, bounds: bounds, name: info[kCGWindowOwnerName as String] as? String ?? "?")
    }
}

func settle(_ seconds: TimeInterval) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }

var failures = 0
func check(_ label: String, _ ok: Bool, _ detail: String = "") {
    print("\(ok ? "PASS" : "FAIL")  \(label)\(detail.isEmpty ? "" : "  (\(detail))")")
    if !ok { failures += 1 }
}

/// The overlay is the full-screen window this process owns, the pill the small one.
func presence() -> (overlay: Int?, pill: Int?, order: [Listed]) {
    let order = listed()
    let mine = order.enumerated().filter { $0.element.pid == me }
    let overlay = mine.first { $0.element.bounds.width > 400 }?.offset
    let pill = mine.first { $0.element.bounds.width <= 400 }?.offset
    return (overlay, pill, order)
}

func describe(_ order: [Listed], around index: Int?) -> String {
    guard let index else { return "not on screen" }
    return order[max(0, index - 2)...min(order.count - 1, index + 2)].map { "\($0.name)#\($0.id)@\($0.layer)" }.joined(separator: " > ")
}

/// Presence sits right above `anchor` and the app's windows over it: the overlay, then the pill on top. Allows two ticks for a
/// window that just appeared or moved.
func expectAbove(_ anchor: CGWindowID, _ label: String) async {
    var detail = ""
    for _ in 0..<3 {
        let (overlay, pill, order) = presence()
        guard let target = order.firstIndex(where: { $0.id == anchor }) else { detail = "window \(anchor) is not on screen"; break }
        detail = describe(order, around: target)
        // The app's own windows macOS keeps over its window (child windows) count as the window.
        var top = target
        while top > 0, order[top - 1].pid == order[target].pid, order[top - 1].layer == order[target].layer { top -= 1 }
        if overlay == top - 1 && pill == top - 2 { check(label, true, detail); return }
        await settle(PresenceStack.interval)
    }
    check(label, false, detail)
}

MainActor.assumeIsolated {
    SessionControls.embedded = true
    NSApplication.shared.setActivationPolicy(.accessory)
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first else {
        print("\(bundleID) is not running. Open it with a window, then run the lab again."); exit(2)
    }
    guard let target = listed().first(where: { $0.pid == app.processIdentifier && $0.layer == 0 && $0.bounds.width > 100 }) else {
        print("\(app.localizedName ?? bundleID) has no window on screen. Open one, then run the lab again."); exit(2)
    }
    print("Target: \(target.name) window #\(target.id) at \(target.bounds)")
    let cursor = AgentCursor.shared
    Task { @MainActor in
        cursor.begin(windowFrame: target.bounds, windowID: target.id, appName: target.name, purpose: "Checking presence")
        await settle(0.5)
        await expectAbove(target.id, "presence starts right above the window")

        // Someone else's app in front: it covers presence as it covers the window.
        if let other = listed().first(where: { $0.pid != app.processIdentifier && $0.pid != me && $0.layer == 0 && $0.bounds.width > 100 }),
           let otherApp = NSRunningApplication(processIdentifier: other.pid) {
            otherApp.activate(options: [])
            await settle(0.4)
            let (overlay, _, order) = presence()
            let front = order.firstIndex { $0.id == other.id }
            check("\(other.name) brought forward covers presence", front != nil && overlay != nil && front! < overlay!, describe(order, around: overlay))
            await expectAbove(target.id, "presence stays right above the window under \(other.name)")
        } else {
            print("SKIP  no other app window on screen to bring forward")
        }

        // The agent's app comes forward: presence follows within one tick, not seconds later.
        app.activate(options: [])
        await settle(PresenceStack.interval * 2.5)
        await expectAbove(target.id, "presence follows the window when its app comes forward")

        // Clicks land where the cursor goes.
        for step in 0..<3 {
            let point = CGPoint(x: target.bounds.midX + CGFloat(step - 1) * 80, y: target.bounds.midY)
            cursor.feedback(action: "click", phase: .dispatched, screenPoint: point)
            await settle(0.35)
        }

        // A window that closed: presence leaves the screen; the pill stays in reach.
        cursor.retarget(windowFrame: target.bounds, windowID: 0x7fff_fff0, anchor: 0x7fff_fff0)
        await settle(0.3)
        let gone = presence()
        check("a closed window takes presence off screen", gone.overlay == nil, describe(gone.order, around: gone.overlay))
        // Above every app window; system windows (menu bar, notifications) may still be above it.
        let frontApp = gone.order.firstIndex { $0.layer <= Int(CGWindowLevelForKey(.statusWindow)) && $0.pid != me }
        check("the pill stays in front while the window is gone", gone.pill != nil && frontApp.map { gone.pill! < $0 } ?? true, describe(gone.order, around: gone.pill))

        // Back to the window.
        cursor.retarget(windowFrame: target.bounds, windowID: target.id, anchor: target.id)
        await settle(0.3)
        await expectAbove(target.id, "presence comes back right above the window")

        cursor.end(finished: true)
        let ended = Date()
        while presence().overlay != nil, Date().timeIntervalSince(ended) < 4 { await settle(0.05) }
        let took = Date().timeIntervalSince(ended)
        check("presence leaves the screen when the session ends", took < 2, String(format: "%.2f s", took))
        print(failures == 0 ? "All checks passed." : "\(failures) check(s) failed.")
        exit(failures == 0 ? 0 : 1)
    }
}
NSApplication.shared.run()
