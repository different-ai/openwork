import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ServerConfig } from "../src/types.js";

import { RESOURCE_URI, startAppServer } from "./fixtures/workspace-mcp-app.js";

describe("MCP App launch sessions", () => {
  let dir: string;
  let workspaceRoot: string;
  let config: ServerConfig;
  let app: ReturnType<typeof startAppServer>;
  let intercept: Parameters<typeof startAppServer>[1];
  const previous = { ...process.env };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "openwork-mcp-app-launch-"));
    workspaceRoot = join(dir, "workspace");
    app = startAppServer("workspace", request => intercept?.(request));
    process.env.OPENWORK_RUNTIME_DB = join(dir, "runtime.sqlite");
    process.env.OPENCODE_CONFIG_DIR = join(dir, "opencode-global");
    process.env.XDG_CONFIG_HOME = join(dir, "xdg");
    delete process.env.OPENWORK_ALLOW_PRIVATE_MCP_URLS;
    delete process.env.OPENWORK_DEV_MODE;
    mkdirSync(workspaceRoot);
    writeFileSync(join(workspaceRoot, "opencode.json"), JSON.stringify({ mcp: { from_file: { type: "remote", url: app.url } } }));
    config = {
      host: "127.0.0.1", port: 0, token: "test", hostToken: "host-test", configPath: join(dir, "server.json"),
      desktopWorkspaceMcpApps: true,
      approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false,
      startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
    };
    const { addMcp } = await import("../src/mcp.js");
    await addMcp(config, "ws_launch_session", "board", { type: "remote", url: app.url });
  });

  afterAll(() => {
    app.stop();
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    rmSync(dir, { recursive: true, force: true });
  });

  test("an App's first calls reuse the connection that opened it", async () => {
    const { callMcpAppTool, releaseMcpAppLaunch, resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const base = { serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot };
    const opened = await resolveMcpAppResource({ ...base, context: { sessionId: null, readOnly: false }, projectedToolName: "board_open_app" });
    expect(opened?.html).toContain("<p>Board</p>");
    expect(opened?.resourceUri).toBe(RESOURCE_URI);
    expect(app.methods.filter(method => method === "resources/read")).toHaveLength(1);
    expect(opened?.launchId).toBeString();
    const call = { ...base, launchId: opened!.launchId, sessionId: null, serverName: "board", name: "list_items", resourceUri: RESOURCE_URI, arguments: {} };

    // A cached-result peek, then the call itself.
    await callMcpAppTool({ ...call, checkOnly: true });
    const result = await callMcpAppTool(call);
    expect(result.content).toEqual([{ type: "text", text: "3 items" }]);

    const count = (method: string) => app.methods.filter((entry) => entry === method).length;
    expect(count("initialize")).toBe(1);
    // Tools are still listed fresh for the open, the peek and the call.
    expect(count("tools/list")).toBe(3);
    expect(count("tools/call")).toBe(1);

    // Releasing the launch closes its connection; a later call is refused, not reconnected.
    expect(releaseMcpAppLaunch(config, base.workspaceId, opened!.launchId!)).toBe(true);
    await expect(callMcpAppTool(call)).rejects.toMatchObject({ code: "stale_launch_context" });
    expect(count("initialize")).toBe(1);
  });

  test("only connection origins can request WebSockets, and only loopback can use plaintext", async () => {
    const { resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const { dedicatedViewResponse, mcpAppSandboxPageHeaders } = await import("../src/mcp-app-sandbox.js");
    const open = (csp: Record<string, string[]>) => {
      intercept = ({ method, id }) => method === "resources/read" ? Response.json({ jsonrpc: "2.0", id, result: {
        contents: [{ uri: RESOURCE_URI, mimeType: "text/html;profile=mcp-app", text: "<p>Board</p>", _meta: { ui: { csp } } }],
      } }) : undefined;
      return resolveMcpAppResource({ serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot, projectedToolName: "board_open_app" });
    };
    try {
      const view = await open({ connectDomains: ["wss://CHAT.example:443/", "wss://chat.example", "ws://localhost:3000"] });
      if (!view) throw new Error("Missing view");
      expect(view.csp.connectDomains).toEqual(["wss://chat.example", "ws://localhost:3000"]);
      const query = new URLSearchParams({ csp: JSON.stringify(view.csp) });
      for (const header of [mcpAppSandboxPageHeaders(query)["Content-Security-Policy"],
        dedicatedViewResponse(view.html, view.csp).headers.get("Content-Security-Policy")]) {
        expect(header?.split("; ").filter(rule => rule.includes("ws"))).toEqual(["connect-src wss://chat.example ws://localhost:3000"]);
      }
      for (const key of ["resourceDomains", "frameDomains", "baseUriDomains"]) {
        await expect(open({ [key]: ["wss://chat.example"] })).rejects.toMatchObject({ code: "invalid_resource_csp" });
      }
      for (const origin of ["ws://localhost.example", "ws://192.168.1.1", "wss://*.example", "wss://user@chat.example",
        "wss://chat.example/path", "wss://chat.example?query", "wss://chat.example#fragment", "wss://chat.example%3B"]) {
        await expect(open({ connectDomains: [origin] })).rejects.toMatchObject({ code: "invalid_resource_csp" });
      }
    } finally { intercept = undefined; }
  });

  test("releasing a launch during tool discovery refuses the call without closing the busy client", async () => {
    const { callMcpAppTool, releaseMcpAppLaunch, resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const base = { serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot };
    const opened = await resolveMcpAppResource({ ...base, context: { sessionId: null, readOnly: false }, projectedToolName: "board_open_app" });
    const launchId = opened?.launchId;
    if (!launchId) throw new Error("Expected a live launch");
    const call = { ...base, launchId, sessionId: null, serverName: "board", name: "list_items", resourceUri: RESOURCE_URI };
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const before = app.methods.length;
    intercept = async ({ method }) => {
      if (method !== "tools/list") return;
      started.resolve();
      await finish.promise;
    };
    const pending = Promise.allSettled([callMcpAppTool(call)]);
    try {
      await started.promise;
      expect(releaseMcpAppLaunch(config, base.workspaceId, launchId)).toBe(true);
    } finally {
      finish.resolve();
      intercept = undefined;
    }
    expect(await pending).toMatchObject([{ status: "rejected", reason: { code: "stale_launch_context" } }]);
    expect(app.methods.slice(before)).not.toContain("tools/call");
  });

  test.each(["succeeds", "fails"])("a failed action retires its client without disrupting a sibling that %s", async (sibling) => {
    const { callMcpAppTool, releaseMcpAppLaunch, resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const base = { serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot };
    const opened = await resolveMcpAppResource({ ...base, context: { sessionId: null, readOnly: false }, projectedToolName: "board_open_app" });
    const launchId = opened?.launchId;
    if (!launchId) throw new Error("Expected a live launch");
    const call = { ...base, launchId, sessionId: null, serverName: "board", name: "list_items", resourceUri: RESOURCE_URI };
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const before = app.methods.length;
    let calls = 0;
    intercept = async ({ method, id }) => {
      if (method !== "tools/call") return;
      calls += 1;
      if (calls === 1) {
        started.resolve();
        await finish.promise;
        if (sibling === "succeeds") return;
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "Sibling failed" } });
      }
      if (calls === 2) return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "Fixture failed" } });
    };
    const pending = Promise.allSettled([callMcpAppTool(call)]);
    try {
      await started.promise;
      await expect(callMcpAppTool(call)).rejects.toMatchObject({ code: "tool_call_failed", message: expect.stringContaining("Fixture failed") });
      await expect(callMcpAppTool(call)).resolves.toMatchObject({ content: [{ type: "text", text: "3 items" }] });
      finish.resolve();
      if (sibling === "succeeds") {
        expect(await pending).toMatchObject([{ status: "fulfilled", value: { content: [{ type: "text", text: "3 items" }] } }]);
      } else {
        expect(await pending).toMatchObject([{ status: "rejected", reason: { code: "tool_call_failed", message: expect.stringContaining("Sibling failed") } }]);
      }
      await expect(callMcpAppTool(call)).resolves.toMatchObject({ content: [{ type: "text", text: "3 items" }] });
      const methods = app.methods.slice(before);
      expect(methods.filter(method => method === "initialize")).toHaveLength(1);
      expect(methods.filter(method => method === "tools/call")).toHaveLength(4);
    } finally {
      finish.resolve();
      await pending;
      intercept = undefined;
      releaseMcpAppLaunch(config, base.workspaceId, launchId);
    }
  });

  test("loopback requires the desktop workspace connection added in Settings", async () => {
    const { resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const base = { serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot };
    await expect(resolveMcpAppResource({ ...base, projectedToolName: "from_file_open_app" })).rejects.toMatchObject({ code: "unsafe_server_url" });
    await expect(resolveMcpAppResource({ ...base, serverConfig: { ...config, desktopWorkspaceMcpApps: false }, projectedToolName: "board_open_app" })).rejects.toMatchObject({ code: "unsafe_server_url" });
  });

  test("a localhost workspace App stays on the endpoint registered for it", async () => {
    const { addMcp } = await import("../src/mcp.js");
    const { resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const { createDesktopLoopbackMcpFetch } = await import("../src/local-managed-mcp-url-guard.js");
    const url = new URL(app.url);
    url.hostname = "localhost";
    await addMcp(config, "ws_launch_session", "local_board", { type: "remote", url: url.href });
    const opened = await resolveMcpAppResource({
      serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot,
      context: { sessionId: null, readOnly: true }, projectedToolName: "local_board_open_app",
    });
    expect(opened?.html).toContain("<p>Board</p>");
    const send = createDesktopLoopbackMcpFetch(url);
    await expect(send(new URL("/other", url))).rejects.toThrow("changed its configured endpoint");
    const redirect = new URL("/redirect", url);
    await expect(createDesktopLoopbackMcpFetch(redirect)(redirect)).rejects.toThrow();
  });

  test("a read-only open still resolves, without a launch", async () => {
    const { resolveMcpAppResource } = await import("../src/mcp-app-host.js");
    const before = app.methods.length;
    const opened = await resolveMcpAppResource({
      serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot,
      context: { sessionId: null, readOnly: true }, projectedToolName: "board_open_app",
    });
    expect(opened?.launchId).toBeUndefined();
    expect(app.methods.slice(before).filter((method) => method === "initialize")).toHaveLength(1);
  });

  test("a declared origin and devices preserve the result and isolate the view without replay", async () => {
    const { releaseMcpAppLaunch, resolveMcpAppResource, serveMcpView } = await import("../src/mcp-app-host.js");
    const before = app.methods.length;
    intercept = ({ method, id }) => method === "resources/read" ? Response.json({ jsonrpc: "2.0", id, result: {
      contents: [{ uri: RESOURCE_URI, mimeType: "text/html;profile=mcp-app", text: "<p>Complete</p>",
        _meta: { ui: { domain: "other.host.example", permissions: { microphone: {}, camera: {}, geolocation: {}, custom: {} } } } }],
    } }) : undefined;
    try {
      const resolve = () => resolveMcpAppResource({ serverConfig: config, workspaceId: "ws_launch_session", workspaceRoot,
        context: { sessionId: null, readOnly: false }, projectedToolName: "board_open_app" });
      const first = await resolve();
      const next = await resolve();
      expect(first?.access).toEqual({ dedicated: true, devices: ["microphone", "camera"] });
      expect(first?.provider?.id).toMatch(/^[a-f0-9]{32}$/);
      expect(next?.provider?.id).toBe(first?.provider?.id);
      expect(next?.provider?.viewKey).not.toBe(first?.provider?.viewKey);
      const url = new URL(`http://mcp-${first?.provider?.id}.localhost/view/${first?.provider?.viewKey}`);
      const request = (url: URL, dest = "iframe") => serveMcpView(config, new Request(url, { headers: { "sec-fetch-dest": dest } }), url);
      expect(request(url, "document")?.status).toBe(404);
      expect(request(new URL("/health", url))?.status).toBe(404);
      expect(request(new URL(url.href.replace(first!.provider!.id, "another")))?.status).toBe(404);
      expect(await request(url)?.text()).toContain("<p>Complete</p>");
      const { serve } = await import("../src/serve-node.js");
      const server = await serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
        return serveMcpView(config, req, new URL(req.url)) ?? new Response("api");
      } });
      try {
        const { get } = await import("node:http");
        const load = (path: string) => new Promise<number | undefined>((resolve, reject) => {
          get({ host: "127.0.0.1", port: server.port, path, headers: {
            Host: `${url.hostname}:${server.port}`, "sec-fetch-dest": "iframe",
          } }, res => { res.resume(); resolve(res.statusCode); }).on("error", reject);
        });
        expect(await load(url.pathname)).toBe(200);
        expect(await load("/health")).toBe(404);
      } finally { await server.stop(); }
      releaseMcpAppLaunch(config, "ws_launch_session", first!.launchId!);
      expect(request(url)?.status).toBe(404);
      releaseMcpAppLaunch(config, "ws_launch_session", next!.launchId!);
      expect(app.methods.slice(before)).not.toContain("tools/call");
    } finally { intercept = undefined; }
  });
});
