import XCTest
@testable import ComputerUse

final class PresenceAndBackgroundTests: XCTestCase {
    /// Presence's own windows belong to pid 1, the agent's app to 100, others to 200.
    private func entry(_ id: CGWindowID, layer: Int = 0, x: CGFloat = 0) -> PresenceStack.Entry {
        PresenceStack.Entry(id: id, pid: id < 10 ? 1 : id < 20 ? 100 : 200, layer: layer, bounds: CGRect(x: x, y: 0, width: 400, height: 300))
    }

    func testPresenceSettledRightAboveTheWindowStaysPut() throws {
        // Front to back: pill 2, overlay 1, the agent's window 10, another app's window 20.
        let plan = try XCTUnwrap(PresenceStack.plan(windows: [entry(2), entry(1), entry(10), entry(20)], window: 10, anchor: 10, overlay: 1, pill: 2))
        XCTAssertFalse(plan.restack)
        XCTAssertEqual(plan.anchor, 10)
        XCTAssertEqual(plan.frame, entry(10).bounds)
    }

    func testAWindowBetweenPresenceAndItsWindowRestacks() throws {
        // The agent's app came forward over presence.
        let raised = try XCTUnwrap(PresenceStack.plan(windows: [entry(10), entry(2), entry(1), entry(20)], window: 10, anchor: 10, overlay: 1, pill: 2))
        XCTAssertTrue(raised.restack)
        // The pill alone fell behind.
        let pillBehind = try XCTUnwrap(PresenceStack.plan(windows: [entry(1), entry(10), entry(2)], window: 10, anchor: 10, overlay: 1, pill: 2))
        XCTAssertTrue(pillBehind.restack)
        // Presence not on screen yet.
        XCTAssertTrue(try XCTUnwrap(PresenceStack.plan(windows: [entry(10)], window: 10, anchor: 10, overlay: 1, pill: nil)).restack)
    }

    func testADialogIsTheAnchorAndItsLevelIsPresencesLevel() throws {
        // A floating panel the agent works in, over its window: presence goes above the panel,
        // at the panel's level, and the outline stays on the window.
        let plan = try XCTUnwrap(PresenceStack.plan(windows: [entry(2, layer: 3), entry(1, layer: 3), entry(15, layer: 3, x: 50), entry(10)],
            window: 10, anchor: 15, overlay: 1, pill: 2))
        XCTAssertFalse(plan.restack)
        XCTAssertEqual(plan.anchor, 15)
        XCTAssertEqual(plan.level, 3)
        XCTAssertEqual(plan.frame, entry(10).bounds)
    }

    func testTheAppsOwnWindowsOverItsWindowCountAsTheWindow() throws {
        // A child window of the app (11) that macOS keeps over its window: presence above both is settled.
        let plan = try XCTUnwrap(PresenceStack.plan(windows: [entry(2), entry(1), entry(11), entry(10), entry(20)], window: 10, anchor: 10, overlay: 1, pill: 2))
        XCTAssertFalse(plan.restack)
        XCTAssertEqual(plan.anchor, 10)
        // Another app's window there is not.
        XCTAssertTrue(try XCTUnwrap(PresenceStack.plan(windows: [entry(2), entry(1), entry(21), entry(10)], window: 10, anchor: 10, overlay: 1, pill: 2)).restack)
    }

    func testAClosedDialogFallsBackToTheWindow() throws {
        let plan = try XCTUnwrap(PresenceStack.plan(windows: [entry(1), entry(10)], window: 10, anchor: 15, overlay: 1, pill: nil))
        XCTAssertEqual(plan.anchor, 10)
        XCTAssertFalse(plan.restack)
    }

    func testAWindowOffScreenTakesPresenceOffScreen() {
        // Closed, minimized, hidden or on another Space: never stacked against a missing window,
        // which would put presence in front of everything.
        XCTAssertNil(PresenceStack.plan(windows: [entry(1), entry(20)], window: 10, anchor: 10, overlay: 1, pill: 2))
    }

    func testCommandShortcutsTheMenusListRunInTheBackground() {
        let undo = Action.key("z", .maskCommand)
        XCTAssertTrue(InputDelivery.stepNeedsFront(undo, route: .appKit), "a shortcut no menu lists still needs the front")
        XCTAssertFalse(InputDelivery.stepNeedsFront(undo, route: .appKit, inMenus: { _ in true }))
        let entries = [MenuEntry(path: ["Edit", "Undo"], shortcut: "command+z")]
        XCTAssertEqual(InputDelivery.menuForShortcut(undo, in: entries), ["Edit", "Undo"])
        XCTAssertTrue(undo.isCommandKey)
        XCTAssertFalse(Action.key("a", []).isCommandKey)
    }

    func testAnAppThatRefusedBackgroundKeysTakesTheFrontForKeysOnly() {
        XCTAssertFalse(InputDelivery.stepNeedsFront(.type("hello"), route: .appKit))
        XCTAssertTrue(InputDelivery.stepNeedsFront(.type("hello"), route: .appKit, keysNeedFront: true))
        XCTAssertTrue(InputDelivery.stepNeedsFront(.key("a", []), route: .appKit, keysNeedFront: true))
        XCTAssertFalse(InputDelivery.stepNeedsFront(.click(CGPoint(x: 5, y: 5), 1, []), route: .appKit, keysNeedFront: true),
            "clicks stay in the background")
        XCTAssertFalse(InputDelivery.stepNeedsFront(.scroll(CGPoint(x: 5, y: 5), 0, 40), route: .appKit, keysNeedFront: true))
    }

    func testTheLiveViewMasksOnlyWithARecentCompleteScanOfItsWindow() {
        let scan = PrivacyScan(window: 10, bounds: CGRect(x: 0, y: 0, width: 400, height: 300), masks: [], complete: true, at: 100)
        XCTAssertTrue(scan.fits(10, now: 100.9, maxAge: LiveView.maskAge))
        XCTAssertFalse(scan.fits(10, now: 101.2, maxAge: LiveView.maskAge), "older than a second")
        XCTAssertFalse(scan.fits(11, now: 100.5, maxAge: LiveView.maskAge), "another window's scan")
        XCTAssertFalse(scan.fits(10, now: 99, maxAge: LiveView.maskAge), "a clock that went back")
        let incomplete = PrivacyScan(window: 10, bounds: scan.bounds, masks: [], complete: false, at: 100)
        XCTAssertFalse(incomplete.fits(10, now: 100.1, maxAge: LiveView.maskAge), "an incomplete scan never unmasks a frame")
    }
}
