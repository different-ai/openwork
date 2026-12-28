import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

const cwd = new URL("../", import.meta.url);
const command = ["--conditions=development", "--import", "tsx", "scripts/extension-actions-mcp.ts"];
const target = { extensionId: "demo", action: "count" };
const allowed = JSON.stringify([{ ...target, argumentKeys: ["text"] }]);
const list = "openwork_extension_actions";
const call = "openwork_extension_call";

async function connect(t: TestContext, origin: string, token: string) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [...command, origin, allowed], cwd: import.meta.dirname + "/..",
    env: { OPENWORK_EXTENSION_CLIENT_TOKEN: token }, stderr: "pipe",
  });
  const client = new Client({ name: "desktop", version: "1" });
  await client.connect(transport);
  t.after(() => client.close());
  return client;
}

function result(raw: unknown) {
  const reply = CallToolResultSchema.parse(raw);
  assert.ok(!reply.isError);
  const [body] = reply.content;
  assert.equal(body.type, "text");
  return JSON.parse(body.text);
}

test("a fresh agent discovers only its selected operation and loses access on revocation", { timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "stdio-ext-")));
  let calls = 0;
  let denied = false;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json",
    logRequests: false, engineAutoUpgrade: false,
    extensionActions: [{
      version: 1, ...target, title: "Count", description: "Count letters.",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
      handle({ args }) {
        if (typeof args.text !== "string") throw new Error("Expected text");
        return { ok: true, count: args.text.length, calls: ++calls };
      },
    }],
    extensionActionAccess: { policies: [{ id: "editing", version: 1, evaluate: () => denied ? "deny" : "pass" }] },
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  t.after(async () => { await app.stop(); await rm(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${app.port}`;
  const headers = { "x-openwork-host-token": config.hostToken, "content-type": "application/json" };
  const issued = await fetch(`${origin}/tokens`, { method: "POST", headers, body: JSON.stringify({ scope: "collaborator" }) });
  assert.equal(issued.status, 201);
  const { token, id } = await issued.json();
  const client = await connect(t, origin, token);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), [list, call]);
  const catalog = result(await client.callTool({ name: list }));
  assert.equal(catalog.actions.length, 1);
  assert.deepEqual(catalog.actions[0].argumentKeys, ["text"]);
  const invoke = (args = {}) => client.callTool({ name: call, arguments: { ...target, args: { text: "note", ...args } } });
  assert.equal((await invoke({ extra: true })).isError, true);
  assert.deepEqual(result(await invoke()), { ok: true, count: 4, calls: 1 });
  denied = true;
  assert.equal((await invoke()).isError, true);
  denied = false;
  const revoke = await fetch(`${origin}/tokens/${id}`, { method: "DELETE", headers });
  assert.equal(revoke.status, 200);
  assert.equal((await invoke()).isError, true);
  assert.equal((await client.callTool({ name: list })).isError, true);
  assert.equal(calls, 1);
});

test("HTTP redirects, oversized replies and private errors stay inside the transport", async t => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    if (paths.length === 1) res.writeHead(307, { location: "/another" }).end();
    else if (paths.length === 2) res.writeHead(200, { "content-type": "application/json" }).end(" ".repeat(70_000) + '{"ok":true}');
    else res.writeHead(403).end("private message");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = await connect(t, `http://127.0.0.1:${address.port}`, "fixture");
  for (let i = 0; i < 3; i++) {
    const reply = await client.callTool({ name: call, arguments: target });
    assert.equal(reply.isError, true);
    assert.doesNotMatch(JSON.stringify(reply), /private message|fixture/);
  }
  assert.deepEqual(paths, Array(3).fill("/experimental/extensions/call"));
});

test("the launcher requires an explicit client credential, destination and action list", () => {
  for (const [url, selection, token] of [
    ["http://server.invalid", allowed, "fixture"], ["https://server.invalid/path", allowed, "fixture"],
    ["https://server.invalid", "[]", "fixture"], ["https://server.invalid", allowed, ""],
  ]) {
    const run = spawnSync(process.execPath, [...command, url, selection], {
      cwd, env: { OPENWORK_EXTENSION_CLIENT_TOKEN: token }, encoding: "utf8", timeout: 10_000,
    });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, /Provide a server origin/);
    assert.doesNotMatch(run.stderr, /fixture/);
  }
});
