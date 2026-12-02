import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isTrustedCloudMcpEndpointForGlobalPersist } from "../src/cloud-mcp-health.js";
import {
  readOpenWorkConnectMcpServerIndexWithDiagnostics,
  trustedAppHostCloudEndpoint,
} from "../src/connect-mcp-server-catalog.js";
import { readActivatedEnterpriseDenOrigins } from "../src/enterprise-den-origin.js";

const WEB = "https://openwork.example.com";
const API = "https://api.openwork.example.com";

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
    enterpriseActivation: { activatedAt: "2026-12-01T00:00:00.000Z", denBaseUrl: WEB },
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

describe("self-hosted Enterprise with separate web and API origins", () => {
  test("reads the API origin recorded for the activated Den", async () => {
    activatedSplitOrigin();
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: API });
  });

  test("ignores an API origin recorded for a different Den than the activated one", async () => {
    activatedSplitOrigin({ baseUrl: "https://other.example.com" });
    expect(await readActivatedEnterpriseDenOrigins()).toEqual({ webOrigin: WEB, apiOrigin: null });
  });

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

  test("reads the Connect catalog from the API origin", async () => {
    activatedSplitOrigin();
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(
      { type: "remote", url: `${API}/mcp/agent` },
      "Bearer token",
      catalogDen([server(API)]),
    );
    expect(result.diagnostic).toBe("ready");
    expect(result.index?.servers[0]?.url).toBe(`${API}/mcp/agent/connections/conn-1`);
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
