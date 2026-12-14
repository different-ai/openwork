import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import path from "node:path";

// What a logged field may hold. There is no free-text kind: a value is a
// number, a boolean or a label fixed in source, so a title, a path, a message
// or anything else a person typed has no way into the file.
export const count = Object.freeze({ kind: "count" });
export const flag = Object.freeze({ kind: "flag" });
/** One of the labels listed here. */
export const oneOf = (...labels) => Object.freeze({ kind: "label", labels: new Set(labels) });
/** A short lower-case identifier, for failure codes that are written in source and too many to list. */
export const code = Object.freeze({ kind: "code" });

const eventName = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const fieldName = /^[a-z][a-z0-9_]{0,31}$/;
const codeValue = /^[a-z][a-z0-9_]{0,47}$/;
const reserved = new Set(["at", "pid", "event"]);
const lost = "log.lost";

function accepts(kind, value) {
  if (kind === count) return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
  if (kind === flag) return typeof value === "boolean";
  if (kind === code) return typeof value === "string" && codeValue.test(value);
  return kind?.kind === "label" && typeof value === "string" && kind.labels.has(value);
}

/**
 * The fields of a record exactly as they may be written, or null when the event
 * is unknown or any field is missing from its declaration or holds another kind.
 * A record is kept whole or not at all: nothing is trimmed into shape.
 */
export function diagnosticFields(vocabulary, event, fields = {}) {
  const declared = Object.hasOwn(vocabulary, event) ? vocabulary[event] : null;
  if (!declared || !fields || typeof fields !== "object" || Array.isArray(fields)) return null;
  const kept = {};
  for (const [name, value] of Object.entries(fields)) {
    if (!Object.hasOwn(declared, name) || !accepts(declared[name], value)) return null;
    kept[name] = value;
  }
  return kept;
}

/**
 * A small, bounded log of events from one area of the desktop, kept on this
 * computer under <userData>/logs. Best effort: logging never changes what the
 * app does, so every failure to write is swallowed.
 * @param {{ directory: string, fileName: string, vocabulary: Record<string, Record<string, object>>, maxBytes?: number, perSecond?: number, now?: () => number }} options
 */
export function createDiagnosticLog({ directory, fileName, vocabulary, maxBytes = 1024 * 1024, perSecond = 50, now = Date.now }) {
  if (!/^[a-z][a-z0-9-]*\.log$/.test(fileName)) throw new TypeError("A diagnostic log needs a plain .log file name.");
  for (const [event, fields] of Object.entries(vocabulary)) {
    if (!eventName.test(event) || event === lost) throw new TypeError(`Diagnostic event "${event}" needs a dotted lower-case name.`);
    for (const [name, kind] of Object.entries(fields)) {
      if (!fieldName.test(name) || reserved.has(name)) throw new TypeError(`Diagnostic field "${event}.${name}" needs a plain lower-case name.`);
      if (kind !== count && kind !== flag && kind !== code && kind?.kind !== "label") throw new TypeError(`Diagnostic field "${event}.${name}" needs a kind.`);
    }
  }
  const filePath = path.join(directory, fileName);
  let size = null;
  let second = 0;
  let written = 0;
  let rejected = 0;
  let limited = 0;

  const append = (record) => {
    try {
      const line = `${JSON.stringify(record)}\n`;
      const bytes = Buffer.byteLength(line);
      if (size === null) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        try { size = statSync(filePath).size; } catch { size = 0; }
      }
      if (size + bytes > maxBytes) { renameSync(filePath, `${filePath}.1`); size = 0; }
      appendFileSync(filePath, line, { mode: 0o600 });
      size += bytes;
      return true;
    } catch {
      size = null;
      return false;
    }
  };

  return {
    filePath,
    /** Writes one event. Returns false when it was not written. */
    record(event, fields = {}) {
      const kept = diagnosticFields(vocabulary, event, fields);
      if (!kept) { rejected += 1; return false; }
      const time = now();
      const current = Math.floor(time / 1000);
      if (current !== second) { second = current; written = 0; }
      if (written >= perSecond) { limited += 1; return false; }
      const at = new Date(time).toISOString();
      // Said once, before the next line: what did not fit the vocabulary or the budget.
      if (rejected || limited) {
        if (append({ at, pid: process.pid, event: lost, rejected, rate_limited: limited })) { rejected = 0; limited = 0; }
      }
      written += 1;
      return append({ at, pid: process.pid, event, ...kept });
    },
    /** Both files, newest last, for a person or an agent reading them here. */
    read() {
      const read = (file) => { try { return readFileSync(file, "utf8").slice(-maxBytes); } catch { return ""; } };
      return { filePath: `<userData>/logs/${fileName}`, previous: read(`${filePath}.1`), current: read(filePath) };
    },
  };
}
