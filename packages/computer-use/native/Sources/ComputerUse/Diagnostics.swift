import Darwin
import Foundation

/// What the helper did and why, for the desktop's local log. A value is a
/// number, a boolean or a fixed label, so nothing a window shows, no title,
/// app name, text or path, has a way in.
enum Diagnostics {
    enum Event: String, CaseIterable {
        case helperStart = "helper.start"
        case sessionOpen = "session.open"
        case sessionClose = "session.close"
        case watchStart = "watch.start"
        case watchStop = "watch.stop"
        case watchSummary = "watch.summary"
        case watchDrop = "watch.drop"
    }

    enum Field: String, CaseIterable {
        case mode, delivery, followed
        case byPerson = "by_person"
        case windowMs = "window_ms"
        case frames
        case longestGapMs = "longest_gap_ms"
        case skippedBusy = "skipped_busy"
        case skippedInFlight = "skipped_in_flight"
        case skippedPaused = "skipped_paused"
        case skippedIdle = "skipped_idle"
        case skippedBackpressure = "skipped_backpressure"
        case dropped, code, count
    }

    /// A failure's own code. Codes are written in this source, never read from an app.
    struct Code: Hashable {
        let raw: String
        init(_ error: Error) {
            let code = (error as? UseError)?.code ?? (error is CancellationError ? "cancelled" : "other")
            raw = code.range(of: "^[a-z][a-z0-9_]{0,47}$", options: .regularExpression) == nil ? "other" : code
        }
    }

    enum Value: Equatable {
        case count(Int)
        case flag(Bool)
        case mode(AccessMode)
        case delivery(InputDelivery)
        case code(Code)

        fileprivate var json: Any {
            switch self {
            case .count(let value): return max(0, min(value, 1_000_000_000))
            case .flag(let value): return value
            case .mode(let value): return value.rawValue
            case .delivery(let value): return value.rawValue
            case .code(let value): return value.raw
            }
        }
    }

    /// The desktop asks for these when it keeps a log; any other host hears nothing.
    static let hostVariable = "OPENWORK_COMPUTER_USE_DIAGNOSTICS"
    private static let enabled = ProcessInfo.processInfo.environment[hostVariable] == "1"
    private static let queue = DispatchQueue(label: "openwork.computer-use.diagnostics", qos: .utility)
    private static let lock = NSLock()
    private static var waiting = 0
    private static var failed = false

    static func line(_ event: Event, _ fields: [Field: Value] = [:]) -> Data {
        let values = Dictionary(uniqueKeysWithValues: fields.map { ($0.key.rawValue, $0.value.json) })
        let data = try! JSONSerialization.data(withJSONObject: ["e": event.rawValue, "f": values], options: [.sortedKeys])
        return data + Data([10])
    }

    /// Never waits: a host that stops reading loses lines, not the session.
    static func emit(_ event: Event, _ fields: [Field: Value] = [:]) {
        guard enabled else { return }
        let admitted = lock.withLock { () -> Bool in
            guard !failed, waiting < 64 else { return false }
            waiting += 1
            return true
        }
        guard admitted else { return }
        let data = line(event, fields)
        queue.async {
            var offset = 0
            while offset < data.count {
                let written = data.withUnsafeBytes { Darwin.write(STDERR_FILENO, $0.baseAddress!.advanced(by: offset), data.count - offset) }
                if written > 0 { offset += written } else if errno != EINTR { lock.withLock { failed = true }; break }
            }
            lock.withLock { waiting -= 1 }
        }
    }
}

/// The live view's health between two log lines: how many frames went out, the
/// longest wait for one, and why the rest were not captured. One timer tick
/// only counts, so the log stays a few lines however long the view is watched.
struct WatchStats {
    enum Skip: CaseIterable {
        case busy, inFlight, paused, idle, backpressure

        var field: Diagnostics.Field {
            switch self {
            case .busy: return .skippedBusy
            case .inFlight: return .skippedInFlight
            case .paused: return .skippedPaused
            case .idle: return .skippedIdle
            case .backpressure: return .skippedBackpressure
            }
        }
    }

    typealias Line = (event: Diagnostics.Event, fields: [Diagnostics.Field: Diagnostics.Value])
    static let window: TimeInterval = 5

    private var started: TimeInterval?
    private var lastFrame: TimeInterval?
    private var frames = 0
    private var longestGap: TimeInterval = 0
    private var skipped: [Skip: Int] = [:]
    private var dropped: [Diagnostics.Code: Int] = [:]

    private mutating func begin(_ now: TimeInterval) {
        if started == nil { started = now; lastFrame = now }
    }

    mutating func frame(at now: TimeInterval) {
        begin(now)
        longestGap = max(longestGap, now - (lastFrame ?? now))
        lastFrame = now; frames += 1
    }

    mutating func skip(_ reason: Skip, at now: TimeInterval) {
        begin(now)
        skipped[reason, default: 0] += 1
    }

    mutating func drop(_ code: Diagnostics.Code, at now: TimeInterval) {
        begin(now)
        dropped[code, default: 0] += 1
    }

    /// The lines for a finished window, or for whatever was counted when `force` ends the watch.
    mutating func flush(at now: TimeInterval, force: Bool = false) -> [Line] {
        guard let started, force || now - started >= Self.window else { return [] }
        let milliseconds = { (seconds: TimeInterval) in Diagnostics.Value.count(Int((seconds * 1000).rounded())) }
        var summary: [Diagnostics.Field: Diagnostics.Value] = [
            .windowMs: milliseconds(now - started), .frames: .count(frames),
            .longestGapMs: milliseconds(max(longestGap, now - (lastFrame ?? now))),
            .dropped: .count(dropped.values.reduce(0, +)),
        ]
        for reason in Skip.allCases { summary[reason.field] = .count(skipped[reason, default: 0]) }
        var lines: [Line] = [(.watchSummary, summary)]
        for (code, count) in dropped.sorted(by: { $0.key.raw < $1.key.raw }) {
            lines.append((.watchDrop, [.code: .code(code), .count: .count(count)]))
        }
        // The gap carries over: a view that stays blank keeps growing it across windows.
        let carried = lastFrame
        self = WatchStats()
        if !force { self.started = now; lastFrame = carried }
        return lines
    }
}
