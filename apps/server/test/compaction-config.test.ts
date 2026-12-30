import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

test("workspace config saves one engine default and refuses non-boolean compaction settings", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "openwork-compaction-")));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [],
    workspaces: [{ id: "fixture", name: "Fixture", path: root, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated",
    logFormat: "json", logRequests: false,
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  try {
    const url = `http://127.0.0.1:${app.port}/workspace/fixture/config`;
    const headers = { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" };
    const read = async () => {
      const response = await fetch(url, { headers });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.equal((await read()).autoCompactDefault, true);
    for (const auto of [false, "false", true]) {
      const result = await fetch(url, {
        method: "PATCH", headers, body: JSON.stringify({ opencode: { compaction: { auto } } }),
      });
      assert.equal(result.status, typeof auto === "boolean" ? 200 : 400);
      const stored = await read();
      assert.equal(stored.autoCompactDefault, auto === true);
      assert.equal(stored.autoCompactManaged, false);
      assert.equal(stored.opencode.compaction.auto, auto === true);
    }
  } finally {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  }
});
