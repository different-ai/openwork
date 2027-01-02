import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLocalComputerAdapter } from "./computer-local.mjs";

// The real adapter loads the MCP SDK, so these run where the workspace is installed.
const tools = ["computer_discover", "computer_open_session", "computer_observe", "computer_zoom", "computer_act", "computer_session_status", "computer_close_session"];
const private_ = ["Quarterly payroll.xlsx", "/Users/ada/Secrets", "hunter2", "ada@example.com"];

function folder(t) {
  const directory = mkdtempSync(join(tmpdir(), "openwork-diagnostics-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  return directory;
}
const lines = (file) => readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const withoutClock = (records) => records.map(({ at, pid, ...rest }) => rest);

// Stands in for the native helper: answers the permission check, speaks the
// seven-tool handshake, and writes its events to stderr when the desktop asks.
const helper = `#!/usr/bin/env node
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
          event("session.open", { mode: "control", delivery: "background" });
          event("watch.summary", { window_ms: 5000, frames: 0, longest_gap_ms: 5000, dropped: 0, skipped_busy: 25, skipped_in_flight: 0, skipped_paused: 0, skipped_idle: 0, skipped_backpressure: 0 });
        }
        reply({ content: [{ type: "text", text: "{}" }], isError: message.params.name === "computer_zoom" });
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
`;

const spawnChild = process.platform === "win32"
  ? (binary, args, options) => spawn(process.execPath, [binary, ...args], options)
  : spawn;

test("a computer session leaves its connection, calls and helper events in the log", async (t) => {
  const directory = folder(t);
  const binary = join(directory, "ComputerUse");
  writeFileSync(binary, helper);
  chmodSync(binary, 0o755);
  const logs = join(directory, "logs");
  const adapter = createLocalComputerAdapter({
    platform: "darwin", osRelease: "24.0.0", resourcesPath: "", appRoot: directory,
    fileExists: (candidate) => candidate === binary, diagnosticsDirectory: () => logs, spawnChild,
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
    { event: "session.open", mode: "control", delivery: "background", conn: 1 },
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
  const adapter = createLocalComputerAdapter({ platform: "darwin", osRelease: "24.0.0", resourcesPath: "", appRoot: directory, fileExists: (candidate) => candidate === binary, spawnChild });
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
