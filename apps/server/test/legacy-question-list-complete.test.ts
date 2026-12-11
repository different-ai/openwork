import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearEnginePoolForConfig, EnginePool, setEnginePoolForConfig, type EnginePoolConnection } from "../src/engine-pool.js";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

const primaryItems = [{ id: "primary-request" }];
const drainingItems = [{ id: "draining-request" }];
const cleanups: (() => void | Promise<void>)[] = [];
let list: (path: string) => Promise<Response>;
let draining: EnginePoolConnection;
let drainingUrl: string;
let drainingResponse = () => Response.json(drainingItems);

beforeAll(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "legacy-pending-list-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const primaryServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(primaryItems) });
  cleanups.push(() => primaryServer.stop(true));
  const drainingServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => drainingResponse() });
  cleanups.push(() => drainingServer.stop(true));
  drainingUrl = drainingServer.url.origin;
  const primary: EnginePoolConnection = {
    generationId: "primary", role: "primary", baseUrl: primaryServer.url.origin, username: "opencode", password: "fixture",
  };
  draining = { ...primary, generationId: "draining", role: "draining", baseUrl: drainingUrl };
  const configPath = join(root, "server.json");
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath,
    approval: { mode: "auto", timeoutMs: 1_000 }, corsOrigins: [],
    workspaces: [{ id: "fixture", name: "Fixture", path: root, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated",
    logFormat: "json", logRequests: false,
  };
  const server = await startServer(config, { deferManagedEngineStartup: true });
  cleanups.push(() => server.stop());
  const pool = new EnginePool({
    config,
    template: { cwd: root, runtimeConfigPath: configPath, env: {}, reservedPorts: () => [] },
    hooks: {
      reloadInPlace: async () => {}, engineBusy: async () => false, postRefreshSync: async () => {},
      writeRuntimeConfigFile: async () => ({ path: configPath }), registerTrusted: () => {}, clearTrusted: () => {},
    },
  });
  pool.connections = () => [primary, draining];
  pool.routeRequest = () => ({ target: primary, fallback: null });
  setEnginePoolForConfig(config, pool);
  cleanups.push(() => clearEnginePoolForConfig(config));
  list = path => fetch(`http://127.0.0.1:${server.port}/workspace/fixture/opencode${path}`, {
    headers: { Authorization: `Bearer ${config.token}` },
  });
});

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

for (const path of ["/question", "/permission"]) {
  test(`${path} merges the primary and draining pending lists`, async () => {
    draining.baseUrl = drainingUrl;
    drainingResponse = () => Response.json(drainingItems);
    const response = await list(path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([...primaryItems, ...drainingItems]);
  });

  test.each([
    ["network error", null],
    ["non-2xx response", () => Response.json(drainingItems, { status: 503 })],
    ["non-array response", () => Response.json({ unexpected: drainingItems })],
    ["wrapped array response", () => Response.json({ items: drainingItems })],
    ["malformed JSON response", () => new Response("not JSON")],
  ] as const)(`${path} fails closed on a draining %s`, async (_failure, reply) => {
    draining.baseUrl = reply ? drainingUrl : "http://127.0.0.1:0";
    if (reply) drainingResponse = reply;
    const response = await list(path);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "opencode_unreachable" });
  });
}
