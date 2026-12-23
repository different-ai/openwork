import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isTrustedCloudMcpEndpointForGlobalPersist } from "../src/cloud-mcp-health.js";
import {
  findOpenWorkConnectMcpAppHostServer,
  readOpenWorkConnectMcpServerIndexWithDiagnostics,
  refreshOpenWorkConnectMcpAppHostCatalog,
  trustedAppHostCloudEndpoint,
  writeOpenWorkConnectMcpAppHostAuthorization,
} from "../src/connect-mcp-server-catalog.js";
import { readActivatedEnterpriseDenOrigins } from "../src/enterprise-den-origin.js";
import { createDesktopBootstrapSetter } from "../../desktop/electron/desktop-bootstrap-ipc.mjs";
import { desktopActivationRequired } from "../../desktop/electron/desktop-distribution.mjs";
import { writeGlobalRuntimeOpencodeConfig } from "../src/runtime-opencode-config-store.js";
import type { ServerConfig } from "../src/types.js";

const WEB = "https://openwork.example.com";
const API = "https://api.openwork.example.com";
const OTHER = "https://other.example.com";
const activation = { activatedAt: "2026-12-01T00:00:00.000Z", denBaseUrl: WEB };

let dir = "";
let bootstrapPath = "";
const previousPath = process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;

function writeBootstrap(value: Record<string, unknown>) {
  writeFileSync(bootstrapPath, JSON.stringify(value));
}

function activatedSplitOrigin(overrides: Record<string, unknown> = {}) {
  writeBootstrap({
    baseUrl: WEB,
    apiBaseUrl: API,
    requireSignin: true,
    enterpriseActivation: { ...activation, denApiBaseUrl: API },
    ...overrides,
  });
}

function catalogDen(servers: Array<Record<string, unknown>>) {
  return async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.method === "initialize") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } });
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    const text = JSON.stringify({ schemaVersion: "openwork.connect/mcp-servers/1", servers });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { contents: [{ uri: body.params.uri, text }] } });
  };
}

const server = (origin: string) => ({
  connectionId: "conn-1",
  name: "Notion",
  description: null,
  url: `${origin}/mcp/agent/connections/conn-1`,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "openwork-split-origin-"));
  bootstrapPath = join(dir, "desktop-bootstrap.json");
  process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = bootstrapPath;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (previousPath === undefined) delete process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
  else process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = previousPath;
});

describe("Enterprise trust follows the configured base URL", () => {
  test("trusts the activation when the base URL has the same origin", async () => {
    writeBootstrap({ baseUrl: `${WEB}/setup`, enterpriseActivation: activation });
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: null });
  });

  test("trusts neither server when the base URL switches away from the activation", async () => {
    activatedSplitOrigin({ baseUrl: OTHER });
    expect(await readActivatedEnterpriseDenOrigins()).toBeNull();
    for (const origin of [WEB, API, OTHER]) {
      expect(await trustedAppHostCloudEndpoint({ url: `${origin}/mcp/agent` })).toBe(false);
    }
  });

  test("trusts the split activation when the base URL uses its API origin", async () => {
    activatedSplitOrigin({ baseUrl: API });
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: API });
  });

  test("keeps trust when the base URL carries a query or fragment", async () => {
    writeBootstrap({ baseUrl: `${WEB}/?tenant=example#home`, enterpriseActivation: activation });
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: null });
  });

  test("keeps web trust for an older split install whose base URL is the API host", async () => {
    writeBootstrap({ baseUrl: API, enterpriseActivation: activation });
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: null });
    expect(await trustedAppHostCloudEndpoint({ url: `${API}/mcp/agent` })).toBe(false);
  });

  test("does not trust an activation without a base URL", async () => {
    activatedSplitOrigin({ baseUrl: undefined });
    expect(await readActivatedEnterpriseDenOrigins()).toBeNull();
  });
});

describe("self-hosted Enterprise with separate web and API origins", () => {
  test.each(["https://api-portal.example.com", WEB])(
    "reads a catalog from the explicitly approved custom or same-origin API %s",
    async (apiOrigin) => {
      activatedSplitOrigin({ enterpriseActivation: { ...activation, denApiBaseUrl: apiOrigin } });
      expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: apiOrigin === WEB ? null : apiOrigin });
      expect(await trustedAppHostCloudEndpoint({ url: `${apiOrigin}/mcp/agent` })).toBe(true);
      const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
        { type: "remote", url: `${apiOrigin}/mcp/agent` }, "Bearer fixture-token", catalogDen([server(apiOrigin)]),
      );
      expect(result.diagnostic).toBe("ready");
      expect(result.index?.servers[0]?.url).toBe(`${apiOrigin}/mcp/agent/connections/conn-1`);
    },
  );

  test("reads the API origin recorded for the activated Den", async () => {
    activatedSplitOrigin();
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: API });
  });

  test("uses the activated API origin rather than the API URL in settings", async () => {
    activatedSplitOrigin({ apiBaseUrl: OTHER });
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: API });
    expect(await isTrustedCloudMcpEndpointForGlobalPersist(`${OTHER}/mcp/agent`)).toBe(false);
  });

  test.each([undefined, WEB, "http://api.openwork.example.com"])(
    "keeps web-origin catalog access when the activation API URL is %s",
    async (denApiBaseUrl) => {
      activatedSplitOrigin({ enterpriseActivation: { ...activation, denApiBaseUrl } });
      expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: null });
      expect(await trustedAppHostCloudEndpoint({ url: `${API}/mcp/agent` })).toBe(false);
      const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
        { type: "remote", url: `${WEB}/mcp/agent` }, "Bearer token", catalogDen([server(WEB)]),
      );
      expect(result.diagnostic).toBe("ready");
    },
  );

  test.each([OTHER, `${API}:8443`, "http://api.openwork.example.com"])(
    "rejects %s without making a credential-bearing request",
    async (origin) => {
      activatedSplitOrigin({ apiBaseUrl: origin });
      const calls: string[] = [];
      const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
        { type: "remote", url: `${origin}/mcp/agent` }, "Bearer token", async (url) => {
          calls.push(url);
          return new Response(null, { status: 500 });
        },
      );
      expect(result.diagnostic).toBe("untrusted_origin");
      expect(calls).toEqual([]);
    },
  );

  test("trusts the Connect MCP endpoint on the API origin", async () => {
    activatedSplitOrigin();
    expect(await trustedAppHostCloudEndpoint({ url: `${API}/mcp/agent` })).toBe(true);
    expect(await trustedAppHostCloudEndpoint({ url: `${WEB}/mcp/agent` })).toBe(true);
    expect(await trustedAppHostCloudEndpoint({ url: "https://evil.example.com/mcp/agent" })).toBe(false);
    expect(await isTrustedCloudMcpEndpointForGlobalPersist(`${API}/mcp/agent`)).toBe(true);
  });

  test("does not trust the API origin before activation", async () => {
    writeBootstrap({ baseUrl: WEB, apiBaseUrl: API, requireSignin: true });
    expect(await trustedAppHostCloudEndpoint({ url: `${API}/mcp/agent` })).toBe(false);
    expect(await isTrustedCloudMcpEndpointForGlobalPersist(`${API}/mcp/agent`)).toBe(false);
  });

  test("non-interactive preflight cannot grant App Host trust to a changed API", async () => {
    activatedSplitOrigin();
    const distribution = { flavor: "enterprise", requireActivation: true };
    let prompts = 0;
    const set = createDesktopBootstrapSetter({
      distribution, desktopActivationRequired, isDevMode: false, now: () => new Date(), onActivated: () => {},
      store: {
        readDesktopBootstrapConfigSync: () => ({ baseUrl: WEB, apiBaseUrl: API, enterpriseActivation: { ...activation, denApiBaseUrl: API } }),
        setDesktopBootstrapConfig: () => { throw new Error("Preflight must not write settings"); },
      },
      fetcher: async () => Response.json({ denApiUrl: OTHER }),
      confirmActivation: async () => { prompts++; return { status: "approved" }; },
    });
    expect(await set.resolveEnterpriseActivationTarget({ baseUrl: WEB, allowPrompt: false })).toMatchObject({
      status: "confirmation_required", reason: "desktop_confirmation_required", webOrigin: WEB, apiOrigin: OTHER,
    });
    expect(prompts).toBe(0);
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: API });
    expect(await trustedAppHostCloudEndpoint({ url: `${OTHER}/mcp/agent` })).toBe(false);
    expect(await trustedAppHostCloudEndpoint({ url: `${API}/mcp/agent` })).toBe(true);
  });

  test("reads the Connect catalog from the API origin", async () => {
    activatedSplitOrigin();
    const requests: Array<{ url: string; authorization: string | null; redirect?: RequestRedirect }> = [];
    const respond = catalogDen([server(API)]);
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
      { type: "remote", url: `${API}/mcp/agent` },
      "Bearer token",
      async (url, init) => {
        requests.push({ url, authorization: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
        return respond(url, init);
      },
    );
    expect(requests).toEqual(Array(3).fill({ url: `${API}/mcp/agent`, authorization: "Bearer token", redirect: "error" }));
    expect(result.diagnostic).toBe("ready");
    expect(result.index?.servers[0]?.url).toBe(`${API}/mcp/agent/connections/conn-1`);
  });

  test("refreshes a cold catalog with the origin-bound credential only", async () => {
    activatedSplitOrigin();
    const config: ServerConfig = {
      host: "127.0.0.1", port: 0, token: "test", hostToken: "host-test", configPath: join(dir, "server.json"),
      approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false,
      startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
    };
    const workspaceId = "ws_split_origin";
    const endpoint = `${API}/mcp/agent`;
    await writeGlobalRuntimeOpencodeConfig(config, () => ({
      mcp: { "openwork-cloud": { type: "remote", enabled: true, url: endpoint } },
    }));
    await writeOpenWorkConnectMcpAppHostAuthorization(config, workspaceId, "Bearer web-token", `${WEB}/mcp/agent`);
    const respond = catalogDen([server(API)]);
    const tokens: Array<string | null> = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      tokens.push(new Headers(init?.headers).get("authorization"));
      return respond(url, init);
    };
    await expect(refreshOpenWorkConnectMcpAppHostCatalog(config, workspaceId, fetcher)).resolves.toMatchObject({
      status: "unavailable", diagnostic: "missing_app_host_auth",
    });
    expect(tokens).toEqual([]);
    expect(await findOpenWorkConnectMcpAppHostServer(config, workspaceId, { connectionId: "conn-1" })).toBeNull();

    await writeOpenWorkConnectMcpAppHostAuthorization(config, workspaceId, "Bearer api-token", endpoint);
    await expect(refreshOpenWorkConnectMcpAppHostCatalog(config, workspaceId, fetcher)).resolves.toMatchObject({
      status: "synced", diagnostic: "ready",
    });
    expect(tokens).toEqual(["Bearer api-token", "Bearer api-token", "Bearer api-token"]);
    expect(await findOpenWorkConnectMcpAppHostServer(config, workspaceId, { connectionId: "conn-1" })).toMatchObject({
      url: `${API}/mcp/agent/connections/conn-1`,
    });
  });

  test("routes API-origin catalog entries through a web-origin endpoint", async () => {
    activatedSplitOrigin();
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
      { type: "remote", url: `${WEB}/mcp/agent` },
      "Bearer token",
      catalogDen([server(API)]),
    );
    expect(result.diagnostic).toBe("ready");
    expect(result.index?.servers[0]?.url).toBe(`${WEB}/mcp/agent/connections/conn-1`);
  });

  test("rejects catalog entries on an origin the activated Den did not record", async () => {
    activatedSplitOrigin();
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
      { type: "remote", url: `${WEB}/mcp/agent` },
      "Bearer token",
      catalogDen([server("https://evil.example.com")]),
    );
    expect(result.diagnostic).toBe("invalid_proxy_descriptor");
  });
});
