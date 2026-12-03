import { code, count, createDiagnosticLog, flag, oneOf } from "./diagnostic-log.mjs";

/** The helper sends its own events only when the desktop keeps this log. */
export const computerDiagnosticsVariable = "OPENWORK_COMPUTER_USE_DIAGNOSTICS";

const lineLimit = 1024;

/**
 * Everything the computer log can say. `conn` numbers a helper connection
 * since the app started, so the lines of one session can be read together.
 * The helper's events match Diagnostics.swift; the desktop adds the rest.
 * @param {Iterable<string>} tools The helper's tool names.
 */
export function computerDiagnosticVocabulary(tools) {
  const conn = count;
  return {
    // The helper was not started: this Mac, the build or its permissions are not ready.
    "host.unready": { conn, readiness: oneOf("unsupported", "unavailable", "setup-required") },
    "host.connect": { conn, ms: count, ok: flag },
    "host.call": { conn, tool: oneOf(...tools), ms: count, ok: flag },
    "host.close": { conn, ms: count },
    // Lines on the helper's stderr that were not one of its events. Only counted.
    "helper.unread": { conn, lines: count },
    "helper.start": { conn },
    "session.open": { conn, mode: oneOf("observe", "assist", "control"), delivery: oneOf("background", "foreground"), followed: flag },
    "session.close": { conn, by_person: flag },
    "watch.start": { conn },
    "watch.stop": { conn },
    "watch.summary": {
      conn, window_ms: count, frames: count, longest_gap_ms: count, dropped: count,
      skipped_busy: count, skipped_in_flight: count, skipped_paused: count, skipped_idle: count, skipped_backpressure: count,
    },
    "watch.drop": { conn, code, count },
  };
}

const hostEvents = new Set(["host.unready", "host.connect", "host.call", "host.close", "helper.unread"]);

/**
 * The computer log, and a reader for one helper connection's stderr.
 * @param {{ directory: string, tools: Iterable<string>, maxBytes?: number, perSecond?: number, now?: () => number }} options
 */
export function createComputerDiagnostics({ directory, tools, ...options }) {
  const log = createDiagnosticLog({ directory, fileName: "computer-use.log", vocabulary: computerDiagnosticVocabulary(tools), ...options });
  let connections = 0;
  return {
    filePath: log.filePath,
    read: log.read,
    /** One helper connection. `record` is for the desktop's own events. */
    connection() {
      const conn = ++connections;
      let buffered = "";
      let overflow = false;
      let unread = 0;
      let announced = false;
      const reportUnread = () => {
        if (unread && log.record("helper.unread", { conn, lines: unread })) unread = 0;
      };
      // The first one is written at once so a mismatch shows while it happens; the rest when the helper ends.
      const skip = () => {
        unread += 1;
        if (!announced) { announced = true; reportUnread(); }
      };
      const line = (text) => {
        if (!text.trim()) return;
        let parsed;
        try { parsed = JSON.parse(text); } catch { parsed = null; }
        const fields = parsed?.f;
        const mine = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length === 2
          && typeof parsed.e === "string" && !hostEvents.has(parsed.e)
          && fields && typeof fields === "object" && !Array.isArray(fields) && !Object.hasOwn(fields, "conn");
        if (!mine || !log.record(parsed.e, { ...fields, conn })) skip();
      };
      return {
        conn,
        record: (event, fields = {}) => log.record(event, { ...fields, conn }),
        /** Reads the helper's stderr. Text that is not an event is counted and thrown away. */
        read(stream) {
          stream.setEncoding?.("utf8");
          stream.on("data", (chunk) => {
            buffered += String(chunk);
            for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
              const text = buffered.slice(0, end);
              buffered = buffered.slice(end + 1);
              if (overflow || text.length > lineLimit) { overflow = false; skip(); } else line(text);
            }
            // A line this long is not an event; skip to its end without keeping it.
            if (buffered.length > lineLimit) { buffered = ""; overflow = true; }
          });
          stream.on("error", () => {});
          stream.on("end", () => {
            if (overflow || buffered.trim()) skip();
            buffered = ""; overflow = false;
            reportUnread();
          });
        },
        finish: reportUnread,
      };
    },
  };
}
