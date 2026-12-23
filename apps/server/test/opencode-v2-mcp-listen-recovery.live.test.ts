import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import constants from "../../../constants.json" with { type: "json" };

const binary = process.env.OPENWORK_TEST_OPENCODE2;
const needsBinary = `needs: pinned OpenCode ${constants.opencodeV2Version} binary; set OPENWORK_TEST_OPENCODE2`;
const revision = "2026-07-28";
const mcpPath = "/mcp/agent";

async function until<T>(read: () => T | Promise<T>, ready: (value: T) => boolean, deadline: number, label: string): Promise<T> {
  while (Date.now() < deadline) {
    const value = await read();
    if (Date.now() <= deadline && ready(value)) return value;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const tool = (name: string) => ({ name, description: `${name} tool`, inputSchema: { type: "object" as const, properties: {} } });

test("the pinned OpenCode engine recovers its MCP subscription after a TCP reset", { timeout: 90_000 }, async t => {
  if (!binary) {
    t.skip(needsBinary);
    return;
  }
  try { await access(binary); } catch {
    t.skip(`${needsBinary} (${binary})`);
    return;
  }
  const version = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 15_000 });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.match(/\bv?(\d+\.\d+\.\d+)\b/)?.[1], constants.opencodeV2Version);

  let tools = [tool("initial")];
  let listCalls = 0;
  const toolCalls: string[] = [];
  const streams: { socket: Socket; revision: string | null; arrivedAt: number; headersSent: () => boolean }[] = [];
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "fixture", version: "1" }, {
      capabilities: { tools: { listChanged: true }, resources: { listChanged: true } },
    });
    server.setRequestHandler("tools/list", async () => {
      listCalls++;
      return { tools };
    });
    server.setRequestHandler("tools/call", async ({ params: { name } }) => {
      toolCalls.push(name);
      assert.ok(tools.some(tool => tool.name === name));
      return { content: [{ type: "text", text: `ran ${name}` }] };
    });
    return server;
  }, { legacy: "reject" });
  const http = createServer(getRequestListener(async (request, { incoming, outgoing }) => {
    if (new URL(request.url).pathname !== mcpPath) return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const { method } = await request.clone().json() as { method: string };
    const arrivedAt = Date.now();
    const response = await handler.fetch(request);
    if (method === "subscriptions/listen" && response.ok && response.headers.get("content-type")?.includes("text/event-stream")) {
      streams.push({ socket: incoming.socket, revision: request.headers.get("mcp-protocol-version"), arrivedAt, headersSent: () => outgoing.headersSent });
    }
    return response;
  }));

  let root: string | undefined;
  let child: ChildProcess | undefined;
  let childClosed: Promise<void> | undefined;
  let output = "";
  try {
    const temp = process.env.OPENCODE_TEST_TMPDIR ?? join(tmpdir(), "opencode");
    await mkdir(temp, { recursive: true });
    root = await mkdtemp(join(temp, "openwork-mcp-recovery-"));
    const plugin = join(root, "plugin");
    await mkdir(plugin);
    await writeFile(join(plugin, "package.json"), JSON.stringify({ type: "module" }));
    const entry = fileURLToPath(new URL("./fixtures/mcp-listen-recovery-plugin.mjs", import.meta.url));
    const build = spawnSync("bun", ["build", entry, "--target=node", "--format=esm", `--outfile=${join(plugin, "server.js")}`], {
      encoding: "utf8", timeout: 15_000,
    });
    assert.equal(build.status, 0, build.stderr);
    const configDir = join(root, "engine-config");
    await mkdir(configDir);
    await writeFile(join(configDir, "opencode.json"), JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      plugins: [{ package: pathToFileURL(plugin).href }],
      permissions: [{ action: "fixture_notified", resource: "*", effect: "allow" }],
    }));

    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const endpoint = `http://127.0.0.1:${(http.address() as AddressInfo).port}${mcpPath}`;
    const probe = await fetch(endpoint, { method: "GET", signal: AbortSignal.timeout(5_000) });
    assert.equal(probe.status, 405);
    assert.equal(probe.headers.get("allow"), "POST");
    const password = "fixture-password";
    const engine = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: root,
      env: {
        PATH: process.env.PATH, HOME: root, OPENCODE_TEST_HOME: root,
        XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
        XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"),
        OPENCODE_CONFIG_DIR: configDir, OPENCODE_DB: join(root, "engine.db"),
        OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_DISABLE_FILEWATCHER: "true", OPENCODE_PASSWORD: password,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = engine;
    let spawnError: Error | undefined;
    engine.on("error", error => { spawnError = error; });
    childClosed = new Promise(resolve => engine.once("close", () => resolve()));
    engine.stdout.on("data", chunk => { output += String(chunk); });
    engine.stderr.on("data", chunk => { output += String(chunk); });
    const url = await until(() => {
      if (spawnError) throw spawnError;
      assert.ok(engine.exitCode === null && engine.signalCode === null, "engine exited before startup");
      return output.match(/server listening on (http:\/\/[^\s]+)/)?.[1];
    }, Boolean, Date.now() + 15_000, "the engine listener");
    assert.ok(url);
    const request = async (path: string, method: string, payload: unknown, status: number, allowStartup = false) => {
      const response = await fetch(`${url}${path}`, {
        method, body: JSON.stringify(payload), signal: AbortSignal.timeout(5_000),
        headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" },
      });
      const body = await response.text();
      if (allowStartup && response.status === 400 && JSON.parse(body).type === "rpc.unavailable") return undefined;
      assert.equal(response.status, status, `${method} ${path}: ${body}`);
      return body ? JSON.parse(body) : undefined;
    };
    const rpc = (method: string, input = {}) => request(`/api/rpc/fixture.mcp-tools/${method}`, "POST", { input }, 200);
    const catalog = async (): Promise<string[]> => (await rpc("list")).output.tools;

    await until(() => request("/api/rpc/fixture.mcp-tools/list", "POST", { input: {} }, 200, true), Boolean, Date.now() + 5_000, "the catalog probe plugin");
    await request("/api/experimental/mcp/fixture", "PUT", { config: { type: "remote", url: endpoint, enabled: true, oauth: false } }, 204);
    const first = await until(() => streams[0], stream => stream?.headersSent(), Date.now() + 5_000, "the first POST subscriptions/listen stream");
    assert.equal(first.revision, revision);
    await until(catalog, names => names.includes("fixture_initial"), Date.now() + 5_000, "the initial tool in the engine catalog");
    assert.equal(streams.length, 1);
    assert.ok(listCalls > 0);

    const beforeReset = listCalls;
    assert.equal(first.socket.destroyed, false);
    tools = [tool("reconnected")];
    const resetAt = Date.now();
    first.socket.resetAndDestroy();
    // Do not query or reconnect the engine while waiting for automatic recovery.
    const second = await until(() => streams[1], stream => stream?.headersSent(), resetAt + 15_000, "an automatic second POST subscriptions/listen stream");
    assert.equal(second.revision, revision);
    assert.notEqual(second.socket, first.socket);
    await until(catalog, names => names.includes("fixture_reconnected"), Date.now() + 5_000, "the refreshed tool in the engine catalog after reconnect");
    assert.ok(listCalls > beforeReset, "reconnecting causes another tools/list");
    t.diagnostic(`Subscription re-established in ${second.arrivedAt - resetAt} ms; reconnect catalog applied`);

    const beforeNotification = listCalls;
    // Publish only after the engine has applied the reconnect catalog.
    tools = [tool("notified")];
    handler.notify.toolsChanged();
    await until(catalog, names => names.includes("fixture_notified"), Date.now() + 5_000, "the new tool in the engine catalog after tools/list_changed");
    assert.ok(listCalls > beforeNotification, "the notification causes another tools/list");
    const { data: session } = await request("/api/session", "POST", { title: "MCP fixture" }, 200);
    assert.deepEqual((await rpc("call", { sessionID: session.id, agent: "build" })).output, { text: "ran notified" });
    assert.deepEqual(toolCalls, ["notified"]);
    t.diagnostic("Post-reset tools/list_changed published the new tool and tools/call succeeded");
  } catch (error) {
    t.diagnostic(output);
    if (root) {
      for (const dir of [join(root, "state", "opencode", "log"), join(root, "data", "opencode", "log"), join(root, ".local/share/opencode/log")]) {
        const files = await readdir(dir).catch(() => []);
        for (const file of files) t.diagnostic((await readFile(join(dir, file), "utf8")).slice(-12000));
      }
    }
    throw error;
  } finally {
    let engineClosed = true;
    if (child && childClosed) {
      child.kill("SIGKILL");
      engineClosed = await Promise.race([childClosed.then(() => true), sleep(5_000, false, { ref: false })]);
      if (!engineClosed) {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }
    }
    const httpClosed = new Promise<void>(resolve => http.close(() => resolve()));
    http.closeAllConnections();
    try {
      await Promise.all([httpClosed, handler.close()]);
    } finally {
      if (root) await rm(root, { recursive: true, force: true });
    }
    assert.ok(engineClosed, "the engine did not close within 5 seconds of SIGKILL");
  }
});
