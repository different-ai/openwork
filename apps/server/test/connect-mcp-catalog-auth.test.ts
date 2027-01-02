import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readOpenWorkConnectMcpServerIndexWithDiagnostics } from "../src/connect-mcp-server-catalog.js";
import type { McpFetch } from "../src/connect-mcp-transport.js";

const ENDPOINT = "https://app.openworklabs.com/mcp/agent";
const cloudMcp = { type: "remote", url: ENDPOINT };

let dir = "";
const previousPath = process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "openwork-catalog-auth-"));
  process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = join(dir, "desktop-bootstrap.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (previousPath === undefined) delete process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH;
  else process.env.OPENWORK_DESKTOP_BOOTSTRAP_PATH = previousPath;
});

const expiredToken: McpFetch = async () => Response.json(
  { error: "invalid_mcp_token", oauthError: "invalid_token", message: "The MCP bearer token is invalid or expired." },
  { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } },
);

const catalog: McpFetch = async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  if (body.method === "initialize") {
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } });
  }
  if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
  const text = JSON.stringify({
    schemaVersion: "openwork.connect/mcp-servers/1",
    servers: [{ connectionId: "conn-a", name: "Linear", description: null, url: `${ENDPOINT}/connections/conn-a` }],
  });
  return Response.json({ jsonrpc: "2.0", id: body.id, result: { contents: [{ uri: body.params.uri, text }] } });
};

describe("Connect MCP catalog read with an App-host authorization", () => {
  test("reports a rejected authorization as missing App-host auth", async () => {
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(cloudMcp, "Bearer expired", expiredToken);
    expect(result).toEqual({ index: null, diagnostic: "missing_app_host_auth" });
  });

  test.each<[string, McpFetch]>([
    ["a network failure", async () => { throw new TypeError("fetch failed"); }],
    ["a server error", async () => new Response(null, { status: 503 })],
  ])("keeps %s as discovery unavailable", async (_label, fetcher) => {
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(cloudMcp, "Bearer valid", fetcher);
    expect(result).toEqual({ index: null, diagnostic: "discovery_unavailable" });
  });

  test("reads the catalog with a valid authorization", async () => {
    const result = await readOpenWorkConnectMcpServerIndexWithDiagnostics(cloudMcp, "Bearer valid", catalog);
    expect(result.diagnostic).toBe("ready");
    expect(result.index?.servers.map((server) => server.connectionId)).toEqual(["conn-a"]);
  });
});
