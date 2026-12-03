import Foundation
import XCTest
@testable import ComputerUse

final class DiagnosticsTests: XCTestCase {
    private func text(_ event: Diagnostics.Event, _ fields: [Diagnostics.Field: Diagnostics.Value] = [:]) -> String {
        String(decoding: Diagnostics.line(event, fields), as: UTF8.self)
    }

    func testALineIsOneEventWithNumbersBooleansAndFixedLabels() {
        XCTAssertEqual(text(.sessionOpen, [.mode: .mode(.control), .delivery: .delivery(.background), .followed: .flag(true)]),
            "{\"e\":\"session.open\",\"f\":{\"delivery\":\"background\",\"followed\":true,\"mode\":\"control\"}}\n")
        XCTAssertEqual(text(.watchStart), "{\"e\":\"watch.start\",\"f\":{}}\n")
        XCTAssertEqual(text(.watchDrop, [.count: .count(-4)]), "{\"e\":\"watch.drop\",\"f\":{\"count\":0}}\n", "a count is never negative")
    }

    func testAFailureIsLoggedByItsCodeAndNeverByItsMessage() {
        let secret = "Quarterly payroll.xlsx"
        let known = Diagnostics.Code(UseError("stale_observation", "The window \(secret) changed."))
        XCTAssertEqual(known.raw, "stale_observation")
        XCTAssertFalse(text(.watchDrop, [.code: .code(known)]).contains(secret))
        XCTAssertEqual(Diagnostics.Code(CancellationError()).raw, "cancelled")
        XCTAssertEqual(Diagnostics.Code(NSError(domain: secret, code: 7)).raw, "other", "a system error has no code of ours")
        XCTAssertEqual(Diagnostics.Code(UseError(secret, "anything")).raw, "other", "a code that is not a plain label is not written")
    }

    func testTheLiveViewIsSummarisedOncePerWindowWhateverTheFrameRate() {
        var stats = WatchStats()
        XCTAssertTrue(stats.flush(at: 0).isEmpty, "nothing watched, nothing written")
        stats.frame(at: 0)
        for tick in 1...10 { stats.skip(.busy, at: Double(tick) * 0.2) }
        stats.drop(Diagnostics.Code(UseError("watch_inactive", "")), at: 2.2)
        stats.drop(Diagnostics.Code(UseError("watch_inactive", "")), at: 2.4)
        stats.frame(at: 3)
        XCTAssertTrue(stats.flush(at: 4.8).isEmpty, "the window is still open")

        let lines = stats.flush(at: 5)
        XCTAssertEqual(lines.map(\.event), [.watchSummary, .watchDrop])
        XCTAssertEqual(lines[0].fields, [
            .windowMs: .count(5000), .frames: .count(2), .longestGapMs: .count(3000), .dropped: .count(2),
            .skippedBusy: .count(10), .skippedInFlight: .count(0), .skippedPaused: .count(0),
            .skippedIdle: .count(0), .skippedBackpressure: .count(0),
        ])
        XCTAssertEqual(lines[1].fields, [.code: .code(Diagnostics.Code(UseError("watch_inactive", ""))), .count: .count(2)])
    }

    func testAViewThatStaysBlankKeepsGrowingItsGapAcrossWindows() {
        var stats = WatchStats()
        stats.frame(at: 1)
        _ = stats.flush(at: 6)
        stats.skip(.busy, at: 7)
        let next = stats.flush(at: 11)
        XCTAssertEqual(next[0].fields[.frames], .count(0))
        XCTAssertEqual(next[0].fields[.longestGapMs], .count(10_000), "ten seconds since the last frame, not five")
        XCTAssertEqual(next[0].fields[.windowMs], .count(5000))
    }

    func testEndingTheWatchWritesWhatWasCountedAndStartsClean() {
        var stats = WatchStats()
        stats.frame(at: 0)
        stats.skip(.backpressure, at: 0.2)
        let last = stats.flush(at: 1, force: true)
        XCTAssertEqual(last[0].fields[.windowMs], .count(1000))
        XCTAssertEqual(last[0].fields[.skippedBackpressure], .count(1))
        XCTAssertTrue(stats.flush(at: 60, force: true).isEmpty, "a watch that ended has nothing left to write")
    }
}
