import { expect, test, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { writeGlobalRuntimeOpencodeConfig } from "../src/runtime-opencode-config-store.js";
import { writeSandboxSettings } from "../src/sandbox-settings-store.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig } from "../src/types.js";

async function startWithHeldCatalog() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "session-list-startup-")));
  const workspace = join(root, "project");
  await mkdir(workspace);
  const env = {
    OPENWORK_ENGINE_V2_PREVIEW: "1", OPENWORK_ENGINE_V2_CHAT: "1", OPENWORK_OPENCODE2_BIN: "fixture",
    OPENWORK_RUNTIME_DB: join(root, "runtime.sqlite"), OPENCODE_DB: join(root, "history.db"),
    HOME: join(root, "home"), XDG_DATA_HOME: join(root, "home", "data"), XDG_CONFIG_HOME: join(root, "home", "config"),
  };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ features: {} }) });
  let lists = 0;
  const engine = await serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    if (new URL(request.url).pathname === "/api/session") lists += 1;
    return Response.json({ data: [] });
  } });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(root, "state", "server.json"),
    trustedDenOrigin: `http://127.0.0.1:${den.port}`, approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [{ id: "ws_fixture", path: workspace, name: "Fixture", workspaceType: "local", preset: "starter" }],
    authorizedRoots: [root], readOnly: false, engineAutoUpgrade: false, freshInstallEngine: "v2",
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  await writeGlobalRuntimeOpencodeConfig(config, () => ({ provider: { fixture: {
    name: "Fixture", npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:1/v1", apiKey: "not-a-key" },
    models: { "fixture-model": { name: "Fixture model" } },
  } } }));
  const catalogRead = Promise.withResolvers<void>();
  let catalogReady = false;
  const native = await import("../src/managed-opencode-v2.js");
  const nativeStart = vi.spyOn(native, "createManagedOpencodeV2Server").mockImplementation(async () => {
    let models: { providerID: string; id: string }[] = [];
    return {
      url: `http://127.0.0.1:${engine.port}`, username: "fixture", password: "fixture", childPid: 1, exitCode: null, stdout: "", stderr: "",
      projectConfigDisabled: false, health: async () => ({ healthy: true, version: "2.2.6", pid: 1 }),
      fetchJson: async (path) => {
        if (path === "/api/model" && models.length > 0) catalogRead.resolve();
        return { status: 200, json: { data: path === "/api/model" ? catalogReady ? models : [] : path.startsWith("/api/experimental/job") ? [] : {} } };
      },
      async setProviders(specs) { models = specs.flatMap((spec) => spec.models.map((model) => ({ providerID: spec.id, id: model.id }))); },
      async injectProvider() {}, async setSkills() {}, async refreshConfig() {}, async close() {},
      async forkAutomation() { throw new Error("Not used"); },
    };
  });
  const { startServer } = await import("../src/server.js");
  const app = await startServer(config);
  return {
    config,
    catalogRead: catalogRead.promise,
    lists: () => lists,
    list: () => fetch(`http://127.0.0.1:${app.port}/workspace/ws_fixture/opencode2/api/session`, {
      headers: { authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(1_500),
    }),
    async stop() {
      catalogReady = true;
      await app.stop(); await engine.stop(); await den.stop();
      nativeStart.mockRestore();
      for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("the chat list answers while a started engine is still confirming its model catalog", async () => {
  const f = await startWithHeldCatalog();
  try {
    await f.catalogRead;
    const response = await f.list();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(f.lists()).toBe(1);
  } finally { await f.stop(); }
});

test("a sandbox setting the starting engine does not apply still holds the chat list", async () => {
  const f = await startWithHeldCatalog();
  try {
    await f.catalogRead;
    await writeSandboxSettings(f.config, { useSandbox: true, forceSandbox: true });
    expect(await managedDesktopPolicy(f.config).requiresSandbox()).toBe(true);
    await expect(f.list()).rejects.toThrow();
    expect(f.lists()).toBe(0);
  } finally { await f.stop(); }
});
