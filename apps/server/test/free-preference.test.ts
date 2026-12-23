import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startServer } from "../src/server.js";

test("turning off Free persists even before an engine workspace is available", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "free-preference-"));
  const previous = process.env.OPENWORK_DATA_DIR;
  process.env.OPENWORK_DATA_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENWORK_DATA_DIR;
    else process.env.OPENWORK_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const server = await startServer({
    host: "127.0.0.1", port: 0, token: "test-client", hostToken: "test-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], authorizedRoots: [root], workspaces: [],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  }, { deferManagedEngineStartup: true });
  try {
    const url = `http://127.0.0.1:${server.port}/anonymous-inference/preferences`;
    const headers = { "X-OpenWork-Host-Token": "test-host", "Content-Type": "application/json" };
    const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ enabled: false }) });
    const saved = await response.json();
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.equal(saved.enabled, false);
    assert.equal(saved.available, false);
    const current = await fetch(url, { headers });
    assert.equal((await current.json()).enabled, false);
  } finally {
    await server.stop();
  }
});
