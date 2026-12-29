import { expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { planWorkspaceMcpReconcile, type WorkspaceMcpDesiredEntry } from "../src/engine-v2-preview.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { writeGlobalRuntimeOpencodeConfig } from "../src/runtime-opencode-config-store.js";
import { activeSandboxConnectors, sandboxConnectorUrl, sandboxKeptAccess } from "../src/sandbox-connectors.js";
import { applySandboxSettings, writeSandboxSettings } from "../src/sandbox-settings-store.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig } from "../src/types.js";

const CRM = "https://crm.example.com/mcp";
const forceRule = { action: "host_execution", resource: "*", effect: "deny", source: "Everyone" };

async function fixture(options: { feature?: boolean; rules?: unknown[] } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "sandbox-connectors-"));
  const workspace = join(temp, "project");
  await mkdir(workspace);
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "connector-fixture-client", hostToken: "connector-fixture-host", configPath: join(temp, "state", "server.json"),
    trustedDenOrigin: "http://127.0.0.1:1", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], engineAutoUpgrade: false,
    workspaces: [{ id: "ws_connectors", path: workspace, name: "Connector fixture", workspaceType: "local", preset: "starter" }],
    authorizedRoots: [temp], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const requests: string[] = [];
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    const path = new URL(request.url).pathname;
    requests.push(path);
    if (path === "/v1/org") return Response.json({ features: { sandboxConnectors: options.feature ?? true } });
    return Response.json({ agentPermissions: { rules: options.rules ?? [] } });
  } });
  const policy = managedDesktopPolicy(config);
  const signIn = () => policy.setSession({ baseUrl: `http://127.0.0.1:${den.port}`, orgId: "org_connectors", token: "fixture" });
  const servers = (mcp: Record<string, Record<string, unknown>>) => writeGlobalRuntimeOpencodeConfig(config, () => ({ mcp }));
  const force = async (forceSandbox: boolean) => {
    await writeSandboxSettings(config, { useSandbox: forceSandbox, forceSandbox });
    await applySandboxSettings(config);
  };
  const { startServer } = await import("../src/server.js");
  const app = await startServer(config, { deferManagedEngineStartup: true });
  const url = `http://127.0.0.1:${app.port}/workspace/ws_connectors/sandbox-connectors`;
  const headers = { authorization: `Bearer ${config.token}`, "content-type": "application/json" };
  return {
    config, workspace, requests, signIn, servers, force,
    read: async () => (await fetch(url, { headers })).json(),
    write: (body: unknown) => fetch(url, { method: "PUT", headers, body: JSON.stringify(body) }),
    async cleanup() { await app.stop(); await policy.clearSession(); await den.stop(); await rm(temp, { force: true, recursive: true }); },
  };
}

test("only remote connectors on other computers can be kept", () => {
  const remote = (url: string, extra = {}) => ({ type: "remote", url, ...extra });
  expect(sandboxConnectorUrl("crm", remote(CRM), {})).toBe(CRM);
  expect(sandboxConnectorUrl("intranet", remote("http://10.99.98.97/mcp"), {})).toBe("http://10.99.98.97/mcp");
  for (const server of [
    { type: "local", command: ["crm"] }, { type: "local", command: ["crm"], url: CRM }, remote(CRM, { enabled: false }), remote("not a url"), remote("file:///etc/passwd"), null,
    ...["localhost", "LOCALHOST.", "api.localhost", "127.0.0.1", "127.9.9.9", "2130706433", "0x7f.1", "0.0.0.0", "[::1]", "[::]", "[::ffff:127.0.0.1]", hostname()].map(host => remote(`http://${host}:4000/mcp`)),
  ]) expect(sandboxConnectorUrl("crm", server, {}), JSON.stringify(server)).toBeNull();
  for (const name of ["openwork", "openwork_context", "OpenCode", "openwork-cloud", "openwork-direct-crm"]) expect(sandboxConnectorUrl(name, remote(CRM), {}), name).toBeNull();
  const registered = { "openwork-cloud": ["http://127.0.0.1:8790/mcp/agent"] };
  expect(sandboxConnectorUrl("openwork-cloud", remote("http://127.0.0.1:8790/mcp/agent"), registered)).toBe("http://127.0.0.1:8790/mcp/agent");
  expect(sandboxConnectorUrl("openwork-cloud", remote("http://127.0.0.1:9999/mcp/agent"), registered)).toBeNull();
});

test("a person keeps one connector under Force, and changing its address turns it off again", async () => {
  const f = await fixture();
  try {
    await f.signIn();
    await f.servers({ crm: { type: "remote", url: CRM }, wiki: { type: "remote", url: "https://wiki.example.com/mcp" }, files: { type: "local", command: ["files"] } });
    expect(await f.read()).toEqual({ access: "allowed", connectors: [
      { name: "crm", url: CRM, allowed: false }, { name: "wiki", url: "https://wiki.example.com/mcp", allowed: false },
    ] });
    await f.force(true);
    expect(await sandboxKeptAccess(f.config, f.workspace)).toEqual({ connectors: [], skills: true });

    for (const body of [{}, { name: "crm", url: CRM }, { name: "crm", url: CRM, allowed: true, extra: 1 }]) expect((await f.write(body)).status).toBe(400);
    for (const body of [{ name: "files", url: CRM }, { name: "crm", url: "https://other.example.com/mcp" }]) expect((await f.write({ ...body, allowed: true })).status).toBe(409);
    const saved = await f.write({ name: "crm", url: CRM, allowed: true });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ connectors: [{ name: "crm", allowed: true }, { name: "wiki", allowed: false }] });
    expect(await sandboxKeptAccess(f.config, f.workspace)).toEqual({ connectors: [{ name: "crm", url: CRM }], skills: true });
    expect(await sandboxKeptAccess(f.config, join(f.workspace, "elsewhere"))).toEqual({ connectors: [], skills: false });

    await f.servers({ crm: { type: "remote", url: "https://moved.example.com/mcp" } });
    expect(await activeSandboxConnectors(f.config, "ws_connectors")).toEqual([]);
    await f.servers({ crm: { type: "remote", url: CRM } });
    expect((await f.write({ name: "crm", url: CRM, allowed: false })).status).toBe(200);
    expect(await sandboxKeptAccess(f.config, f.workspace)).toEqual({ connectors: [], skills: true });

    await f.force(false);
    expect(await sandboxKeptAccess(f.config, f.workspace)).toEqual({ connectors: [], skills: false });
  } finally { await f.cleanup(); }
});

test("nothing is kept when the feature is off, the organization requires the sandbox, or nobody is signed in", async () => {
  for (const [options, access] of [
    [{ feature: false }, "off"], [{ rules: [forceRule] }, "organization"], [{ signedOut: true }, "off"],
  ] satisfies [{ feature?: boolean; rules?: unknown[]; signedOut?: boolean }, string][]) {
    const f = await fixture(options);
    try {
      if (!("signedOut" in options)) await f.signIn();
      await f.servers({ crm: { type: "remote", url: CRM } });
      await f.force(true);
      expect((await f.write({ name: "crm", url: CRM, allowed: true })).status, access).toBe(200);
      expect(await f.read()).toEqual({ access, connectors: [] });
      expect(await sandboxKeptAccess(f.config, f.workspace), access).toEqual({ connectors: [], skills: false });
    } finally { await f.cleanup(); }
  }
});

test("without a kept connector, Force adds no organization reads to connector upkeep", async () => {
  const f = await fixture();
  try {
    await f.signIn();
    await f.force(true);
    const before = f.requests.length;
    expect(await activeSandboxConnectors(f.config, "ws_connectors")).toEqual([]);
    expect(f.requests.length).toBe(before);
  } finally { await f.cleanup(); }
});

test("Force connects only kept connectors and removes the rest", () => {
  const entry = (url: string): WorkspaceMcpDesiredEntry => ({ config: { type: "remote", url }, fingerprint: url });
  const configured = new Map([["crm", entry(CRM)], ["wiki", entry("https://wiki.example.com/mcp")]]);
  const plan = (input: Partial<Parameters<typeof planWorkspaceMcpReconcile>[0]>) => planWorkspaceMcpReconcile({
    configured, applied: new Map(), live: new Map(), reconnect: new Set(), backedOff: () => false, hostPolicy: "sandbox_only", ...input,
  });
  const connectors = [{ name: "crm", url: CRM }];
  expect(plan({ connectors }).register.map(({ name }) => name)).toEqual(["crm"]);
  expect(plan({ connectors: [{ name: "crm", url: "https://old.example.com/mcp" }] }).register).toEqual([]);
  expect(plan({ connectors, applied: new Map([["crm", CRM], ["wiki", "https://wiki.example.com/mcp"]]) })).toMatchObject({ remove: ["wiki"] });
  expect(plan({ applied: new Map([["crm", CRM]]) })).toMatchObject({ remove: ["crm"], register: [], update: [], restart: [] });
  expect(plan({ connectors, hostPolicy: "unavailable" }).register).toEqual([]);
});
