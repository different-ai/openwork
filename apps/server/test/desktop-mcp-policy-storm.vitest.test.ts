import { afterEach, expect, test, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig, WorkspaceInfo } from "../src/types.js";
import { ApiError } from "../src/errors.js";
import {
  DEN_READ_ATTEMPT_TIMEOUT_MS,
  DEN_READ_RETRY_DELAY_MS,
  DEN_READ_RETRY_MAX_DELAY_MS,
  SANDBOX_FRESHNESS_MS,
  denReadRetryDelayMs,
  managedDesktopPolicy,
} from "../src/managed-desktop-policy.js";
import {
  planWorkspaceMcpReconcile,
  resolveWorkspaceMcpHostPolicy,
  type WorkspaceMcpDesiredEntry,
} from "../src/engine-v2-preview.js";
import { MCP_POST_TIMEOUT_MS } from "../src/connect-mcp-transport.js";
import {
  CLOUD_MCP_PROBE_TIMEOUT_MS,
  clearOpenworkCloudMcpProbeFlights,
  readOpenworkCloudMcpHealth,
  reconcileOpenworkCloudMcp,
  refreshOpenworkCloudMcpCatalog,
} from "../src/cloud-mcp-health.js";
import {
  CONNECT_MCP_SERVER_INDEX_SCHEMA_VERSION,
  CONNECT_MCP_SERVER_INDEX_URI,
  clearOpenWorkConnectMcpCatalogCache,
  findOpenWorkConnectMcpAppHostServer,
  reconcileOpenWorkConnectMcpServers,
  refreshOpenWorkConnectMcpAppHostCatalog,
  writeOpenWorkConnectMcpAppHostAuthorization,
} from "../src/connect-mcp-server-catalog.js";
import { applySandboxSettings, writeSandboxSettings } from "../src/sandbox-settings-store.js";
import { writeGlobalRuntimeOpencodeConfig } from "../src/runtime-opencode-config-store.js";
import { serve } from "../src/serve-node.js";

async function createFixture() {
  const temp = await mkdtemp(join(tmpdir(), "desktop-mcp-policy-storm-"));
  const workspacePath = join(temp, "project");
  await mkdir(workspacePath, { recursive: true });
  const workspace: WorkspaceInfo = {
    id: "ws_storm",
    path: workspacePath,
    name: "Storm fixture",
    workspaceType: "local",
    preset: "starter",
  };
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "fixture-client-token",
    hostToken: "fixture-host-token",
    configPath: join(temp, "state", "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [],
    workspaces: [workspace],
    authorizedRoots: [temp],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "json",
    logRequests: false,
  };
  return {
    config,
    workspace,
    temp,
    cleanup: async () => {
      clearOpenworkCloudMcpProbeFlights();
      clearOpenWorkConnectMcpCatalogCache(config);
      await rm(temp, { recursive: true, force: true });
    },
  };
}

function mcpEntry(url: string): WorkspaceMcpDesiredEntry {
  const config = { type: "remote", url, headers: { Authorization: "Bearer tok" }, oauth: false };
  return { config, fingerprint: JSON.stringify(config) };
}

afterEach(() => {
  vi.restoreAllMocks();
  clearOpenworkCloudMcpProbeFlights();
});

test("transient policy_unavailable or timeout does not evict openwork-cloud while sandbox_only does", async () => {
  const entry = mcpEntry("https://api.openwork.software/mcp/agent");
  const configured = new Map<string, WorkspaceMcpDesiredEntry>([["openwork-cloud", entry]]);
  const applied = new Map<string, string>([["openwork-cloud", entry.fingerprint]]);
  const live = new Map<string, string>([["openwork-cloud", "connected"]]);
  const reconnect = new Set<string>();
  const backedOff = () => false;

  const unavailablePolicy = await resolveWorkspaceMcpHostPolicy({
    policy: {
      assertHostExecution: async () => {
        throw new ApiError(503, "policy_unavailable", "Temporary Den timeout");
      },
      cachedHostExecutionState: async () => "unverified",
    },
    background: false,
    needsMutation: true,
  });
  expect(unavailablePolicy).toBe("unavailable");

  const unavailablePlan = planWorkspaceMcpReconcile({
    configured,
    applied,
    live,
    reconnect,
    backedOff,
    hostPolicy: unavailablePolicy,
  });
  expect(unavailablePlan.remove).toEqual([]);
  expect(unavailablePlan.register).toEqual([]);
  expect(unavailablePlan.update).toEqual([]);
  expect(unavailablePlan.restart).toEqual([]);

  const rotatedEntry = mcpEntry("https://api.openwork.software/mcp/agent?v=2");
  const changedConfigured = new Map<string, WorkspaceMcpDesiredEntry>([["openwork-cloud", rotatedEntry]]);
  const stalePlan = planWorkspaceMcpReconcile({
    configured: changedConfigured,
    applied,
    live,
    reconnect,
    backedOff,
    hostPolicy: unavailablePolicy,
  });
  expect(stalePlan.remove).toEqual(["openwork-cloud"]);
  expect(stalePlan.register).toEqual([]);
  expect(stalePlan.update).toEqual([]);

  const timeoutPolicy = await resolveWorkspaceMcpHostPolicy({
    policy: {
      assertHostExecution: async () => {
        throw new Error("The operation was aborted due to timeout");
      },
      cachedHostExecutionState: async () => "allowed",
    },
    background: true,
    needsMutation: true,
  });
  expect(timeoutPolicy).toBe("unavailable");
  expect(
    planWorkspaceMcpReconcile({ configured, applied, live, reconnect, backedOff, hostPolicy: timeoutPolicy }).remove,
  ).toEqual([]);

  const sandboxOnlyPolicy = await resolveWorkspaceMcpHostPolicy({
    policy: {
      assertHostExecution: async () => {
        throw new ApiError(403, "sandbox_only", "Your organization requires the sandbox.");
      },
      cachedHostExecutionState: async () => "sandbox_only",
    },
    background: false,
    needsMutation: false,
  });
  expect(sandboxOnlyPolicy).toBe("sandbox_only");
  const sandboxOnlyPlan = planWorkspaceMcpReconcile({
    configured,
    applied,
    live,
    reconnect,
    backedOff,
    hostPolicy: sandboxOnlyPolicy,
  });
  expect(sandboxOnlyPlan.remove).toEqual(["openwork-cloud"]);
  expect(sandboxOnlyPlan.register).toEqual([]);
});

test("healthy background MCP health tick uses cached host execution state without uncached Den round-trip", async () => {
  let assertCalls = 0;
  let cachedState: "allowed" | "sandbox_only" | "unverified" = "allowed";
  const policy = {
    assertHostExecution: async () => {
      assertCalls += 1;
    },
    cachedHostExecutionState: async () => cachedState,
  };

  expect(await resolveWorkspaceMcpHostPolicy({ policy, background: true, needsMutation: false })).toBe("allowed");
  expect(assertCalls).toBe(0);

  cachedState = "sandbox_only";
  expect(await resolveWorkspaceMcpHostPolicy({ policy, background: true, needsMutation: false })).toBe("sandbox_only");
  expect(assertCalls).toBe(0);

  cachedState = "allowed";
  expect(await resolveWorkspaceMcpHostPolicy({ policy, background: true, needsMutation: true })).toBe("allowed");
  expect(assertCalls).toBe(1);
});

test("managedDesktopPolicy uses 60s freshness window, 10s attempt timeout, and exponential full-jitter backoff", async () => {
  expect(SANDBOX_FRESHNESS_MS).toBe(60_000);
  expect(DEN_READ_ATTEMPT_TIMEOUT_MS).toBe(10_000);
  expect(DEN_READ_RETRY_DELAY_MS).toBe(1_000);
  expect(DEN_READ_RETRY_MAX_DELAY_MS).toBe(8_000);
  expect(MCP_POST_TIMEOUT_MS).toBe(15_000);
  expect(CLOUD_MCP_PROBE_TIMEOUT_MS).toBe(15_000);

  expect(denReadRetryDelayMs(2, () => 0)).toBe(0);
  expect(denReadRetryDelayMs(2, () => 0.5)).toBe(500);
  expect(denReadRetryDelayMs(2, () => 1)).toBe(1_000);
  expect(denReadRetryDelayMs(3, () => 1)).toBe(2_000);
  expect(denReadRetryDelayMs(4, () => 1)).toBe(4_000);
  expect(denReadRetryDelayMs(6, () => 1)).toBe(8_000);

  const f = await createFixture();
  const baseNow = performance.now.bind(performance);
  let offsetMs = 0;
  vi.spyOn(performance, "now").mockImplementation(() => baseNow() + offsetMs);

  let desktopReads = 0;
  let forceOrg = false;
  const den = await serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/v1/org") return Response.json({ features: {} });
      if (path !== "/v1/me/desktop-config") return new Response(null, { status: 404 });
      desktopReads += 1;
      return Response.json({
        agentPermissions: {
          rules: forceOrg ? [{ action: "host_execution", resource: "*", effect: "deny", source: "Everyone" }] : [],
        },
      });
    },
  });

  const policy = managedDesktopPolicy(f.config);
  try {
    await policy.setSession({ baseUrl: `http://127.0.0.1:${den.port}`, orgId: "org_storm", token: "tok" });
    await policy.current();
    expect(desktopReads).toBe(1);
    expect(await policy.cachedHostExecutionState()).toBe("allowed");

    offsetMs += 55_000;
    await policy.assertHostExecution();
    expect(desktopReads).toBe(1);

    forceOrg = true;
    offsetMs += 6_000;
    await expect(policy.assertHostExecution()).rejects.toMatchObject({ code: "sandbox_only" });
    expect(desktopReads).toBe(2);
    expect(await policy.cachedHostExecutionState()).toBe("sandbox_only");

    await writeSandboxSettings(f.config, { useSandbox: true, forceSandbox: true });
    await applySandboxSettings(f.config);
    expect(await policy.cachedHostExecutionState()).toBe("sandbox_only");
  } finally {
    await policy.clearSession();
    await den.stop();
    await f.cleanup();
  }
});

test("direct cloud tools probe caches successful responses with bounded TTL and never caches failures", async () => {
  const f = await createFixture();
  let mcpPosts = 0;
  let unauthorized = false;
  const mcpServer = await serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      mcpPosts += 1;
      if (unauthorized) {
        return Response.json({ error: "invalid_token" }, { status: 401 });
      }
      const payload: unknown = await request.json();
      const method = typeof payload === "object" && payload !== null && "method" in payload ? payload.method : "";
      const id = typeof payload === "object" && payload !== null && "id" in payload ? payload.id : undefined;
      if (method === "initialize") {
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fixture", version: "1.0.0" } },
          },
          { headers: { "mcp-session-id": "sess-1", "mcp-protocol-version": "2025-06-18" } },
        );
      }
      if (method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (method === "tools/list") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            tools: [{ name: "search_capabilities" }, { name: "execute_capability" }],
          },
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  const mcpUrl = `http://127.0.0.1:${mcpServer.port}/mcp/agent`;
  const nativeEngine = {
    version: "2.2.6",
    request: async (path: string) => {
      if (path === "/api/mcp") {
        return { data: [{ name: "openwork-cloud", status: { status: "connected" } }] };
      }
      return { data: [] };
    },
  };

  try {
    await writeGlobalRuntimeOpencodeConfig(f.config, () => ({
      mcp: {
        "openwork-cloud": {
          type: "remote",
          enabled: true,
          url: mcpUrl,
          headers: { Authorization: "Bearer tok-v1" },
          oauth: false,
        },
      },
    }));

    const first = await readOpenworkCloudMcpHealth({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      probe: true,
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
    });
    expect(first.usable).toBe(true);
    expect(first.tools.direct.checked).toBe(true);
    expect(mcpPosts).toBe(3);

    const second = await readOpenworkCloudMcpHealth({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      probe: true,
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
    });
    expect(second.usable).toBe(true);
    expect(second.tools.direct.checked).toBe(true);
    expect(mcpPosts).toBe(3);

    const nonProbed = await readOpenworkCloudMcpHealth({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      probe: false,
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
    });
    expect(nonProbed.usable).toBe(true);
    expect(mcpPosts).toBe(3);

    const reconciled = await reconcileOpenworkCloudMcp({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      body: {
        workspaceId: f.workspace.id,
        name: "openwork-cloud",
        config: {
          type: "remote",
          enabled: true,
          url: mcpUrl,
          headers: { Authorization: "Bearer tok-v1" },
          oauth: false,
        },
      },
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
      registerRuntimeMcp: async () => ({ registered: ["openwork-cloud"], failures: [] }),
    });
    expect(reconciled.usable).toBe(true);
    expect(mcpPosts).toBe(6);

    clearOpenworkCloudMcpProbeFlights();
    unauthorized = true;
    const failedFirst = await readOpenworkCloudMcpHealth({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      probe: true,
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
    });
    expect(failedFirst.usable).toBe(false);
    expect(mcpPosts).toBe(7);

    const failedSecond = await readOpenworkCloudMcpHealth({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      probe: true,
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
    });
    expect(failedSecond.usable).toBe(false);
    expect(mcpPosts).toBe(8);
  } finally {
    await mcpServer.stop();
    await f.cleanup();
  }
});

test("connect MCP server catalog caches successful reads and refreshes on force or auth rotation", async () => {
  const f = await createFixture();
  const previousDevMode = process.env.OPENWORK_DEV_MODE;
  process.env.OPENWORK_DEV_MODE = "1";
  let mcpPosts = 0;
  let unavailable = false;
  const fetcher = async (_url: string, init?: RequestInit): Promise<Response> => {
    mcpPosts += 1;
    if (unavailable) return new Response(null, { status: 503 });
    const parsed: unknown = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
    const method = typeof parsed === "object" && parsed !== null && "method" in parsed ? parsed.method : "";
    const id = typeof parsed === "object" && parsed !== null && "id" in parsed ? parsed.id : undefined;
    if (method === "initialize") {
      return Response.json(
        { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {} } },
        { headers: { "mcp-session-id": "cat-sess-1" } },
      );
    }
    if (method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (method === "resources/read") {
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: CONNECT_MCP_SERVER_INDEX_URI,
              text: JSON.stringify({
                schemaVersion: CONNECT_MCP_SERVER_INDEX_SCHEMA_VERSION,
                servers: [
                  {
                    connectionId: "conn_1",
                    name: "Docs",
                    description: "Docs MCP",
                    url: "http://127.0.0.1:9999/mcp/agent/connections/conn_1",
                    exposeDirectly: true,
                  },
                ],
              }),
            },
          ],
        },
      });
    }
    return new Response(null, { status: 404 });
  };

  const cloudMcp = {
    type: "remote",
    enabled: true,
    url: "http://127.0.0.1:9999/mcp/agent",
    headers: { Authorization: "Bearer model-tok" },
    oauth: false,
  };

  try {
    const first = await reconcileOpenWorkConnectMcpServers({
      config: f.config,
      workspace: f.workspace,
      cloudMcp,
      appHostAuthorization: "Bearer app-tok-1",
      fetcher,
    });
    expect(first.status).toBe("synced");
    expect(mcpPosts).toBe(3);

    const cached = await reconcileOpenWorkConnectMcpServers({
      config: f.config,
      workspace: f.workspace,
      cloudMcp,
      fetcher,
    });
    expect(cached.status).toBe("synced");
    expect(mcpPosts).toBe(3);

    const forced = await reconcileOpenWorkConnectMcpServers({
      config: f.config,
      workspace: f.workspace,
      cloudMcp,
      fetcher,
      force: true,
    });
    expect(forced.status).toBe("synced");
    expect(mcpPosts).toBe(6);

    const rotated = await reconcileOpenWorkConnectMcpServers({
      config: f.config,
      workspace: f.workspace,
      cloudMcp,
      appHostAuthorization: "Bearer app-tok-2",
      fetcher,
    });
    expect(rotated.status).toBe("synced");
    expect(mcpPosts).toBe(9);

    clearOpenWorkConnectMcpCatalogCache(f.config);
    unavailable = true;
    const failed1 = await reconcileOpenWorkConnectMcpServers({
      config: f.config,
      workspace: f.workspace,
      cloudMcp,
      fetcher,
    });
    expect(failed1.status).toBe("unavailable");
    expect(mcpPosts).toBe(10);

    const failed2 = await reconcileOpenWorkConnectMcpServers({
      config: f.config,
      workspace: f.workspace,
      cloudMcp,
      fetcher,
    });
    expect(failed2.status).toBe("unavailable");
    expect(mcpPosts).toBe(11);
  } finally {
    if (previousDevMode === undefined) delete process.env.OPENWORK_DEV_MODE;
    else process.env.OPENWORK_DEV_MODE = previousDevMode;
    await f.cleanup();
  }
});

test("missing-connector descriptor refresh and refreshOpenworkCloudMcpCatalog bypass cached index", async () => {
  const f = await createFixture();
  const previousDevMode = process.env.OPENWORK_DEV_MODE;
  process.env.OPENWORK_DEV_MODE = "1";
  let includeConnectorX = false;
  let includeConnectorY = false;
  let catalogReads = 0;

  const mcpServer = await serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const payload: unknown = await request.json();
      const method = typeof payload === "object" && payload !== null && "method" in payload ? payload.method : "";
      const id = typeof payload === "object" && payload !== null && "id" in payload ? payload.id : undefined;
      if (method === "initialize") {
        return Response.json(
          { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: {} } },
          { headers: { "mcp-session-id": "cat-refresh-sess" } },
        );
      }
      if (method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (method === "resources/read") {
        catalogReads += 1;
        const origin = new URL(request.url).origin;
        const servers = [
          {
            connectionId: "conn_base",
            name: "Base",
            description: "Base connector",
            url: `${origin}/mcp/agent/connections/conn_base`,
            exposeDirectly: true,
          },
          ...(includeConnectorX ? [{
            connectionId: "conn_x",
            name: "Connector X",
            description: "Added connector X",
            url: `${origin}/mcp/agent/connections/conn_x`,
            exposeDirectly: true,
          }] : []),
          ...(includeConnectorY ? [{
            connectionId: "conn_y",
            name: "Connector Y",
            description: "Added connector Y",
            url: `${origin}/mcp/agent/connections/conn_y`,
            exposeDirectly: true,
          }] : []),
        ];
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: CONNECT_MCP_SERVER_INDEX_URI,
                text: JSON.stringify({
                  schemaVersion: CONNECT_MCP_SERVER_INDEX_SCHEMA_VERSION,
                  servers,
                }),
              },
            ],
          },
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  const mcpUrl = `http://127.0.0.1:${mcpServer.port}/mcp/agent`;
  const nativeEngine = {
    version: "2.2.6",
    request: async (path: string) => {
      if (path === "/api/mcp") {
        return { data: [{ name: "openwork-cloud", status: { status: "connected" } }] };
      }
      return { data: [] };
    },
  };

  try {
    await writeGlobalRuntimeOpencodeConfig(f.config, () => ({
      mcp: {
        "openwork-cloud": {
          type: "remote",
          enabled: true,
          url: mcpUrl,
          headers: { Authorization: "Bearer model-tok" },
          oauth: false,
        },
      },
    }));
    await writeOpenWorkConnectMcpAppHostAuthorization(f.config, f.workspace.id, "Bearer app-host-tok", mcpUrl);

    const initial = await refreshOpenWorkConnectMcpAppHostCatalog(f.config, f.workspace.id);
    expect(initial.status).toBe("synced");
    expect(catalogReads).toBe(1);
    expect(await findOpenWorkConnectMcpAppHostServer(f.config, f.workspace.id, { connectionId: "conn_x" })).toBeNull();

    includeConnectorX = true;
    const forcedMissingRefresh = await refreshOpenWorkConnectMcpAppHostCatalog(f.config, f.workspace.id, undefined, { force: true });
    expect(forcedMissingRefresh.status).toBe("synced");
    expect(catalogReads).toBe(2);
    expect(await findOpenWorkConnectMcpAppHostServer(f.config, f.workspace.id, { connectionId: "conn_x" })).toMatchObject({
      connectionId: "conn_x",
    });

    includeConnectorY = true;
    const inventoryRefresh = await refreshOpenworkCloudMcpCatalog({
      config: f.config,
      workspace: f.workspace,
      directory: f.workspace.path,
      createWorkspaceOpencodeClient: () => {
        throw new Error("Unexpected legacy client");
      },
      nativeEngineForWorkspace: () => nativeEngine,
      registerRuntimeMcp: async () => ({ registered: [], failures: [] }),
    });
    expect(inventoryRefresh.usable).toBe(true);
    expect(inventoryRefresh.connectCatalogDiagnostic).toBe("ready");
    expect(catalogReads).toBe(3);
    expect(await findOpenWorkConnectMcpAppHostServer(f.config, f.workspace.id, { connectionId: "conn_y" })).toMatchObject({
      connectionId: "conn_y",
    });
  } finally {
    await mcpServer.stop();
    if (previousDevMode === undefined) delete process.env.OPENWORK_DEV_MODE;
    else process.env.OPENWORK_DEV_MODE = previousDevMode;
    await f.cleanup();
  }
});
