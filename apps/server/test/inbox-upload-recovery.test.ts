import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { renameWithRetry } from "../src/rename-with-retry.js";
import { startServer } from "../src/server.js";

test("a transient Windows lock publishes an inbox file once without replaying its body", async t => {
  const root = await fs.mkdtemp(join(tmpdir(), "inbox-upload-"));
  const previous = process.env.OPENWORK_DATA_DIR;
  process.env.OPENWORK_DATA_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENWORK_DATA_DIR;
    else process.env.OPENWORK_DATA_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  });
  const app = await startServer({
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], authorizedRoots: [root],
    workspaces: [{ id: "ws_fixture", path: root, name: "Files", workspaceType: "local", preset: "starter" }],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  }, { deferManagedEngineStartup: true });
  const platform = process.platform;
  const rename = fs.rename;
  const attempts: string[] = [];
  const stub = t.mock.method(fs, "rename", async (from: string, to: string) => {
    if (basename(to) === "report.txt") {
      attempts.push(from);
      if (attempts.length === 1) throw Object.assign(new Error("file locked"), { code: "EBUSY" });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    const path = "chat-attachments/session/report.txt";
    const response = await fetch(`http://127.0.0.1:${app.port}/workspace/ws_fixture/inbox?path=${path}`, {
      method: "POST", headers: { authorization: "Bearer test" }, body: "hello",
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, path, bytes: 5 });
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0], attempts[1]);
    const dir = join(root, ".opencode/openwork/inbox/chat-attachments/session");
    assert.deepEqual(await fs.readdir(dir), ["report.txt"]);
    assert.equal(await fs.readFile(join(dir, "report.txt"), "utf8"), "hello");
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    stub.mock.restore();
    syncBuiltinESMExports();
    await app.stop();
  }
});

test("permanent errors and locks outside Windows are not retried", async () => {
  for (const [platform, code] of [["win32", "ENOSPC"], ["linux", "EBUSY"]] as const) {
    let attempts = 0;
    const failure = Object.assign(new Error("rename failed"), { code });
    await assert.rejects(renameWithRetry("temporary", "final", {
      platform, delaysMs: [0], renameImpl: async () => { attempts++; throw failure; },
    }), failure);
    assert.equal(attempts, 1);
  }
});

test("an aborted upload cannot publish a file during a lock retry", async () => {
  const controller = new AbortController();
  let attempts = 0;
  await assert.rejects(renameWithRetry("temporary", "final", {
    platform: "win32", delaysMs: [0], signal: controller.signal,
    renameImpl: async () => {
      if (++attempts === 1) {
        controller.abort();
        throw Object.assign(new Error("locked"), { code: "EPERM" });
      }
    },
  }), { name: "AbortError" });
  assert.equal(attempts, 1);
});
