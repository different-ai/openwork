import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addMcp, setMcpEnabled } from "../src/mcp.js";
import { readRuntimeOpencodeConfig, runtimeMcpMap } from "../src/runtime-opencode-config-store.js";
import type { ServerConfig } from "../src/types.js";

test("concurrent setMcpEnabled calls do not clobber each other or concurrent addMcp updates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-mcp-set-enabled-"));
  const previousOverride = process.env.OPENWORK_RUNTIME_DB;
  delete process.env.OPENWORK_RUNTIME_DB;
  try {
    const config = { configPath: join(dir, "openwork.json") } as ServerConfig;
    const workspaceId = "ws_concurrent";

    await addMcp(config, workspaceId, "alpha", { type: "remote", url: "https://example.com/alpha", enabled: true });
    await addMcp(config, workspaceId, "beta", { type: "remote", url: "https://example.com/beta", enabled: true });

    const [alphaUpdated, betaUpdated] = await Promise.all([
      setMcpEnabled(config, workspaceId, "alpha", false),
      setMcpEnabled(config, workspaceId, "beta", false),
    ]);

    assert.equal(alphaUpdated, true);
    assert.equal(betaUpdated, true);

    const afterToggle = runtimeMcpMap(await readRuntimeOpencodeConfig(config, workspaceId));
    assert.equal(afterToggle.alpha?.enabled, false);
    assert.equal(afterToggle.beta?.enabled, false);

    const [alphaReenabled] = await Promise.all([
      setMcpEnabled(config, workspaceId, "alpha", true),
      addMcp(config, workspaceId, "gamma", { type: "remote", url: "https://example.com/gamma", enabled: true }),
    ]);

    assert.equal(alphaReenabled, true);

    const afterAdd = runtimeMcpMap(await readRuntimeOpencodeConfig(config, workspaceId));
    assert.equal(afterAdd.alpha?.enabled, true);
    assert.equal(afterAdd.beta?.enabled, false);
    assert.equal(afterAdd.gamma?.url, "https://example.com/gamma");
  } finally {
    if (previousOverride === undefined) delete process.env.OPENWORK_RUNTIME_DB;
    else process.env.OPENWORK_RUNTIME_DB = previousOverride;
    await rm(dir, { recursive: true, force: true });
  }
});
