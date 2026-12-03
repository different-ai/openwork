import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { computerDiagnosticVocabulary, createComputerDiagnostics } from "./computer-diagnostics.mjs";
import { createLocalComputerAdapter } from "./computer-local.mjs";
import { code, count, createDiagnosticLog, flag, oneOf } from "./diagnostic-log.mjs";

const tools = ["computer_discover", "computer_open_session", "computer_observe", "computer_zoom", "computer_act", "computer_session_status", "computer_close_session"];
// What a helper bug or a hostile app could try to get written: a window title, a path, typed text.
const private_ = ["Quarterly payroll.xlsx", "/Users/ada/Secrets", "hunter2", "ada@example.com"];

function folder(t) {
  const directory = mkdtempSync(join(tmpdir(), "openwork-diagnostics-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  return directory;
}
const lines = (file) => readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const withoutClock = (records) => records.map(({ at, pid, ...rest }) => rest);

test("a record is written whole, with numbers, booleans and fixed labels only", (t) => {
  const directory = folder(t);
  const log = createDiagnosticLog({
    directory, fileName: "sample.log",
    vocabulary: { "step.done": { ms: count, ok: flag, kind: oneOf("open", "close"), why: code } },
    now: () => Date.UTC(2026, 0, 2, 3, 4, 5),
  });
  assert.equal(log.record("step.done", { ms: 12, ok: true, kind: "open", why: "stale_observation" }), true);
  assert.deepEqual(lines(log.filePath), [
    { at: "2026-01-02T03:04:05.000Z", pid: process.pid, event: "step.done", ms: 12, ok: true, kind: "open", why: "stale_observation" },
  ]);
  assert.equal(statSync(log.filePath).mode & 0o777, 0o600, "only this account reads the file");

  const refused = [
    ["step.other", {}],
    ["step.done", { title: private_[0] }],
    ["step.done", { ms: private_[2] }],
    ["step.done", { ms: 1.5 }],
    ["step.done", { ms: -1 }],
    ["step.done", { ok: "true" }],
    ["step.done", { kind: "rename" }],
    ["step.done", { why: private_[0] }],
    ["step.done", { why: "a".repeat(49) }],
    ["step.done", { ms: 3, ok: true, kind: { toString: () => "open" } }],
    ["__proto__", {}],
    ["step.done", [1]],
  ];
  for (const [event, fields] of refused) assert.equal(log.record(event, fields), false, `${event} ${JSON.stringify(fields)}`);
  assert.equal(lines(log.filePath).length, 1, "a record with one wrong field is not trimmed into shape");

  // The next line says how many were refused, and nothing about them.
  log.record("step.done", { ms: 1 });
  assert.deepEqual(withoutClock(lines(log.filePath)).slice(1), [
    { event: "log.lost", rejected: refused.length, rate_limited: 0 },
    { event: "step.done", ms: 1 },
  ]);
  for (const text of private_) assert.equal(readFileSync(log.filePath, "utf8").includes(text), false);
});

test("a vocabulary cannot declare a free-text field", () => {
  const make = (vocabulary) => () => createDiagnosticLog({ directory: tmpdir(), fileName: "sample.log", vocabulary });
  assert.throws(make({ "step.done": { title: { kind: "text" } } }), /needs a kind/);
  assert.throws(make({ "step.done": { title: String } }), /needs a kind/);
  assert.throws(make({ "Step Done": {} }), /dotted lower-case name/);
  assert.throws(make({ "step.done": { "Window Title": count } }), /plain lower-case name/);
  assert.throws(make({ "step.done": { event: count } }), /plain lower-case name/);
  assert.throws(() => createDiagnosticLog({ directory: tmpdir(), fileName: "../sample.log", vocabulary: {} }), /plain \.log file name/);
});

test("the log is bounded in size and in lines per second", (t) => {
  const directory = folder(t);
  let time = Date.UTC(2026, 0, 1);
  const log = createDiagnosticLog({ directory, fileName: "sample.log", vocabulary: { "tick.seen": { n: count } }, maxBytes: 2_000, perSecond: 5, now: () => time });
  for (let n = 0; n < 40; n++) log.record("tick.seen", { n });
  assert.equal(lines(log.filePath).length, 5, "a burst is cut at the budget");
  time += 1_000;
  log.record("tick.seen", { n: 40 });
  assert.deepEqual(withoutClock(lines(log.filePath)).slice(-2), [{ event: "log.lost", rejected: 0, rate_limited: 35 }, { event: "tick.seen", n: 40 }]);

  for (let second = 0; second < 200; second++) { time += 1_000; log.record("tick.seen", { n: second }); }
  assert.ok(existsSync(`${log.filePath}.1`), "the full file is kept once as .1");
  assert.ok(statSync(log.filePath).size <= 2_000 && statSync(`${log.filePath}.1`).size <= 2_000);
  assert.deepEqual(Object.keys(log.read()), ["filePath", "previous", "current"]);
  assert.equal(log.read().filePath, "<userData>/logs/sample.log", "the export names no home folder");
});

test("the helper's stderr reaches the log only as declared events", async (t) => {
  const directory = folder(t);
  const diagnostics = createComputerDiagnostics({ directory, tools, perSecond: 1_000 });
  const first = diagnostics.connection();
  const second = diagnostics.connection();
  assert.deepEqual([first.conn, second.conn], [1, 2]);

  // A real process, so the bytes arrive split wherever the pipe splits them.
  const script = `
    const out = (value) => process.stderr.write(typeof value === "string" ? value + "\\n" : JSON.stringify(value) + "\\n");
    out({ e: "helper.start", f: {} });
    out({ e: "session.open", f: { mode: "control", delivery: "background", followed: true } });
    out({ e: "watch.summary", f: { window_ms: 5000, frames: 3, longest_gap_ms: 4200, dropped: 2, skipped_busy: 19, skipped_in_flight: 1, skipped_paused: 0, skipped_idle: 0, skipped_backpressure: 0 } });
    out({ e: "watch.drop", f: { code: "stale_observation", count: 2 } });
    out(${JSON.stringify(private_[0])});
    out({ e: "session.open", f: { mode: "control", window_title: ${JSON.stringify(private_[0])} } });
    out({ e: "watch.drop", f: { code: ${JSON.stringify(private_[1])}, count: 1 } });
    out({ e: "watch.summary", f: { frames: ${JSON.stringify(private_[2])} } });
    out({ e: "host.call", f: { tool: "computer_act", ms: 1, ok: true } });
    out({ e: "watch.start", f: { conn: 9 } });
    out({ e: "watch.start", f: {}, note: ${JSON.stringify(private_[3])} });
    out(["watch.start"]);
    out(${JSON.stringify(private_[3])}.repeat(400));
    out({ e: "session.close", f: { by_person: false } });
    process.stderr.write(${JSON.stringify(private_[1])});
  `;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "pipe"] });
  first.read(child.stderr);
  await once(child.stderr, "end");

  const written = readFileSync(diagnostics.filePath, "utf8");
  for (const text of private_) assert.equal(written.includes(text), false, `"${text}" must never be written`);
  assert.deepEqual(withoutClock(lines(diagnostics.filePath)), [
    { event: "helper.start", conn: 1 },
    { event: "session.open", mode: "control", delivery: "background", followed: true, conn: 1 },
    { event: "watch.summary", window_ms: 5000, frames: 3, longest_gap_ms: 4200, dropped: 2, skipped_busy: 19, skipped_in_flight: 1, skipped_paused: 0, skipped_idle: 0, skipped_backpressure: 0, conn: 1 },
    { event: "watch.drop", code: "stale_observation", count: 2, conn: 1 },
    // The first line that is not an event is said at once, by count alone.
    { event: "helper.unread", conn: 1, lines: 1 },
    { event: "log.lost", rejected: 3, rate_limited: 0 },
    { event: "session.close", by_person: false, conn: 1 },
    { event: "helper.unread", conn: 1, lines: 9 },
  ]);
});

test("a line that never ends is dropped without being kept in memory", (t) => {
  const diagnostics = createComputerDiagnostics({ directory: folder(t), tools });
  const connection = diagnostics.connection();
  const stream = new PassThrough();
  connection.read(stream);
  for (let chunk = 0; chunk < 50; chunk++) stream.write(private_[0].repeat(100));
  stream.write(`\n${JSON.stringify({ e: "watch.stop", f: {} })}\n`);
  stream.end();
  return once(stream, "end").then(() => {
    assert.deepEqual(withoutClock(lines(diagnostics.filePath)), [
      { event: "helper.unread", conn: 1, lines: 1 },
      { event: "watch.stop", conn: 1 },
    ]);
  });
});

test("the desktop and the helper name the same events and fields", () => {
  const swift = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/computer-use/native/Sources/ComputerUse/Diagnostics.swift"), "utf8");
  const cases = (name) => {
    const body = new RegExp(`enum ${name}: String, CaseIterable \\{([^}]*)\\}`).exec(swift)?.[1] ?? "";
    return body.split("\n").flatMap((line) => /^\s*case (.*)$/.exec(line)?.[1].split(",") ?? [])
      .map((entry) => /"([^"]+)"/.exec(entry)?.[1] ?? entry.trim());
  };
  const vocabulary = computerDiagnosticVocabulary(tools);
  const helper = Object.keys(vocabulary).filter((event) => !event.startsWith("host.") && event !== "helper.unread");
  assert.deepEqual(cases("Event").sort(), helper.sort());
  const fields = new Set(helper.flatMap((event) => Object.keys(vocabulary[event])));
  fields.delete("conn");
  assert.deepEqual(cases("Field").sort(), [...fields].sort());
});

// Stands in for the native helper: answers the permission check, speaks the
// seven-tool handshake, and writes its events to stderr when the desktop asks.
const helper = `#!${process.execPath}
const say = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (process.argv[2] === "--check") {
  say({ protocolVersion: "openwork.computer-use/1", ok: true, supported: true, accessibility: true, screenRecording: true });
} else {
  const logged = process.env.OPENWORK_COMPUTER_USE_DIAGNOSTICS === "1";
  const event = (e, f = {}) => { if (logged) process.stderr.write(JSON.stringify({ e, f }) + "\\n"); };
  process.stderr.write("dyld: a line the system wrote, naming /Users/ada/Secrets\\n");
  event("helper.start");
  let buffered = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffered += chunk;
    for (let end = buffered.indexOf("\\n"); end >= 0; end = buffered.indexOf("\\n")) {
      const message = JSON.parse(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      const reply = (result) => say({ jsonrpc: "2.0", id: message.id, result });
      if (message.method === "initialize") reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "openwork-computer-use", version: "1.0.0" } });
      if (message.method === "tools/list") reply({ tools: ${JSON.stringify(tools)}.map((name) => ({ name, inputSchema: { type: "object", additionalProperties: false } })) });
      if (message.method === "tools/call") {
        if (message.params.name === "computer_open_session") {
          event("session.open", { mode: "control", delivery: "background", followed: false });
          event("watch.summary", { window_ms: 5000, frames: 0, longest_gap_ms: 5000, dropped: 0, skipped_busy: 25, skipped_in_flight: 0, skipped_paused: 0, skipped_idle: 0, skipped_backpressure: 0 });
        }
        reply({ content: [{ type: "text", text: "{}" }], isError: message.params.name === "computer_zoom" });
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
`;

test("a computer session leaves its connection, calls and helper events in the log", async (t) => {
  const directory = folder(t);
  const binary = join(directory, "ComputerUse");
  writeFileSync(binary, helper);
  chmodSync(binary, 0o755);
  const logs = join(directory, "logs");
  const adapter = createLocalComputerAdapter({
    platform: "darwin", osRelease: "24.0.0", resourcesPath: "", appRoot: directory,
    fileExists: (candidate) => candidate === binary, diagnosticsDirectory: () => logs,
  });
  process.env.OPENWORK_COMPUTER_USE_BINARY = binary;
  t.after(() => { delete process.env.OPENWORK_COMPUTER_USE_BINARY; });

  const connection = await adapter.connect();
  await connection.callTool("computer_open_session", { app_id: "com.example.app", purpose: private_[0] });
  await connection.callTool("computer_zoom", {});
  await connection.close();
  // The helper's last lines can land after its exit is confirmed.
  await new Promise((done) => setTimeout(done, 100));

  const file = join(logs, "computer-use.log");
  const written = readFileSync(file, "utf8");
  for (const text of [...private_, "com.example.app", "dyld"]) assert.equal(written.includes(text), false, `"${text}" must never be written`);
  const records = lines(file);
  for (const record of records) {
    if ("ms" in record) { assert.ok(Number.isSafeInteger(record.ms) && record.ms >= 0); delete record.ms; }
  }
  const expected = [
    { event: "helper.unread", conn: 1, lines: 1 },
    { event: "helper.start", conn: 1 },
    { event: "host.connect", ok: true, conn: 1 },
    { event: "session.open", mode: "control", delivery: "background", followed: false, conn: 1 },
    { event: "watch.summary", window_ms: 5000, frames: 0, longest_gap_ms: 5000, dropped: 0, skipped_busy: 25, skipped_in_flight: 0, skipped_paused: 0, skipped_idle: 0, skipped_backpressure: 0, conn: 1 },
    { event: "host.call", tool: "computer_open_session", ok: true, conn: 1 },
    { event: "host.call", tool: "computer_zoom", ok: false, conn: 1 },
    { event: "host.close", conn: 1 },
  ];
  // The two processes write through one file; within each, order is kept.
  const order = (from) => withoutClock(records).filter((record) => from(record.event));
  const host = (event) => event.startsWith("host.");
  assert.deepEqual(order(host), expected.filter((record) => host(record.event)));
  assert.deepEqual(order((event) => !host(event)), expected.filter((record) => !host(record.event)));
});

test("without a log folder the helper is not asked for events and its stderr is not read", async (t) => {
  const directory = folder(t);
  const binary = join(directory, "ComputerUse");
  writeFileSync(binary, helper);
  chmodSync(binary, 0o755);
  const adapter = createLocalComputerAdapter({ platform: "darwin", osRelease: "24.0.0", resourcesPath: "", appRoot: directory, fileExists: (candidate) => candidate === binary });
  process.env.OPENWORK_COMPUTER_USE_BINARY = binary;
  t.after(() => { delete process.env.OPENWORK_COMPUTER_USE_BINARY; });
  const connection = await adapter.connect();
  await connection.callTool("computer_open_session", {});
  await connection.close();
  assert.deepEqual(existsSync(join(directory, "logs")), false);
});

test("a computer that is not ready says why, and the helper is never started", async (t) => {
  const directory = folder(t);
  const adapter = createLocalComputerAdapter({ platform: "darwin", osRelease: "24.0.0", resourcesPath: "", appRoot: directory, fileExists: () => false, diagnosticsDirectory: () => directory });
  await assert.rejects(adapter.connect(), /helper is missing/);
  assert.deepEqual(withoutClock(lines(join(directory, "computer-use.log"))), [{ event: "host.unready", readiness: "unavailable", conn: 1 }]);
});
