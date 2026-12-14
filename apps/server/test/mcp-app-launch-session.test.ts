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
  const previous = { ...process.env };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "openwork-mcp-app-launch-"));
    workspaceRoot = join(dir, "workspace");
    app = startAppServer();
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
});
