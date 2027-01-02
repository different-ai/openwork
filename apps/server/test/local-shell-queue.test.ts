import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as next } from "node:timers/promises";
import { createLocalShellQueue, localCapacity, stillRunning } from "../src/local-shell-queue.js";
import { localCheck } from "../src/local-checks.js";
import { serve } from "../src/serve-node.js";

const owner = { directory: "/workspace/example", sessionId: "ses_one", callId: "call_one" };
const connection = { url: "http://127.0.0.1:1", username: "test", password: "fixture" };
const signal = new AbortController().signal;

test("only finite local build and test commands consume slots", () => {
  for (const command of ["pnpm check", "cd app && git push origin topic", "git -C app push origin dev", "pnpm --dir app exec bun test", "CI=1 pnpm check", "npm run test:ui", "pnpm --dir app exec vitest run", "swift test", "cargo build", "node scripts/check.mjs", "bun test file.ts"]) {
    assert.equal(localCheck({ command }), true, command);
  }
  for (const command of ["echo pnpm check", "git status", "pnpm exec echo ok", "pnpm checkout", "pnpm dev", "pnpm test --watch", "pnpm start", "git log", "cat file"]) {
    assert.equal(localCheck({ command }), false, command);
  }
  assert.equal(localCheck({ session: "resume", command: "pnpm check" }), false);
  assert.equal(localCapacity(16, 12 * 2 ** 30, 1), 2);
  assert.equal(localCapacity(16, 12 * 2 ** 30, 150), 1);
  assert.equal(localCapacity(16, 2 ** 30, 1), 1);
});

test("chats share slots, cancelled requests never start, background work retains its place", async t => {
  let running = true;
  let enabled = true;
  const queue = createLocalShellQueue(async () => enabled, () => connection, () => 1, async () => running);
  t.after(queue.close);
  const first = await queue.acquire(owner, signal);
  assert.ok(first);
  const abort = new AbortController();
  const second = queue.acquire({ ...owner, sessionId: "ses_two" }, abort.signal);
  const order: string[] = [];
  const third = queue.acquire({ ...owner, sessionId: "ses_three" }, signal).then(key => { order.push("three"); return key; });
  const fourth = queue.acquire({ ...owner, sessionId: "ses_four" }, signal).then(key => { order.push("four"); return key; });
  await next();
  abort.abort();
  await assert.rejects(second, { name: "AbortError" });
  queue.finish(first, true);
  await queue.sweep();
  assert.deepEqual(order, []);
  running = false;
  await queue.sweep();
  assert.ok(await third);
  assert.deepEqual(order, ["three"]);
  enabled = false;
  await queue.sweep();
  assert.equal(await fourth, null);
  assert.equal(await queue.acquire(owner, signal), undefined);
});

test("closing the bridge rejects waiting commands and never grants new work", async () => {
  const queue = createLocalShellQueue(async () => true, () => connection, () => 1);
  assert.ok(await queue.acquire(owner, signal));
  const waiting = queue.acquire({ ...owner, callId: "two" }, signal);
  await next();
  queue.close();
  await assert.rejects(waiting, { name: "AbortError" });
  await assert.rejects(queue.acquire(owner, signal), { name: "AbortError" });
});

test("shell cleanup checks session, call, start time and current ownership before deletion", async t => {
  const deleted: string[] = [];
  const shell = { id: "sh_example", command: "pnpm check", status: "running", time: { started: 10 },
    metadata: { sessionID: owner.sessionId, callID: owner.callId, background: true, persistent: false } };
  let current = shell;
  let session = { id: owner.sessionId, outcome: "interrupted", time: { busy: 1, idle: 12 } };
  const server = await serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    assert.equal(url.searchParams.get("location[directory]"), owner.directory);
    if (request.method === "DELETE") { deleted.push(url.pathname); return new Response(null, { status: 204 }); }
    return Response.json({ data: url.pathname === "/api/shell" ? [shell] : url.pathname === "/api/shell/sh_example" ? current : session });
  } });
  t.after(() => server.stop());
  const inspect = () => stillRunning({ ...connection, url: "http://127.0.0.1:" + server.port }, { ...owner, started: 9, returned: true }, signal);
  for (const metadata of [{ sessionID: "ses_other" }, { callID: "other" }, { persistent: true }]) {
    current = { ...shell, metadata: { ...shell.metadata, ...metadata } };
    await inspect();
  }
  current = { ...shell, time: { started: 11 } };
  await inspect();
  current = shell;
  session.time.busy = 13;
  assert.equal(await inspect(), true);
  session = { id: owner.sessionId, outcome: "succeeded", time: { busy: 1, idle: 12 } };
  assert.equal(await inspect(), true);
  assert.deepEqual(deleted, []);
  session.outcome = "interrupted";
  session.time.busy = 11;
  assert.equal(await inspect(), true);
  assert.deepEqual(deleted, []);
  session.time.busy = 1;
  assert.equal(await inspect(), false);
  assert.deepEqual(deleted, ["/api/shell/sh_example"]);
});
