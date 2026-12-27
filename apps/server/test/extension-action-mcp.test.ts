import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { ApprovalService } from "../src/approvals.js";
import { EnvService } from "../src/env-file.js";
import { ApiError, formatError } from "../src/errors.js";
import { ReloadEventStore } from "../src/events.js";
import { registerExtensionActionMcp, type ExtensionActionMcpOptions } from "../src/extensions/action-mcp.js";
import { readHostResponse } from "../src/host-response.js";
import { registerCoreRoutes } from "../src/routes/core.js";
import { matchRoute, type Route } from "../src/routes/registry.js";
import { startServer } from "../src/server.js";
import { TokenService } from "../src/tokens.js";
import type { ServerConfig } from "../src/types.js";
import { UiControlMailbox } from "../src/ui-control.js";

const list = "openwork_extension_actions";
const call = "openwork_extension_call";
const echo = { extensionId: "example", action: "echo" };

async function connect(t: TestContext, options?: ExtensionActionMcpOptions) {
  const server = new Server({ name: "extensions", version: "1" });
  if (options) registerExtensionActionMcp(server, options);
  const client = new Client({ name: "test", version: "1" });
  const [caller, host] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  t.after(() => server.close());
  await client.connect(caller);
  return client;
}

function text(reply: unknown) {
  const [item] = CallToolResultSchema.parse(reply).content;
  assert.equal(item.type, "text");
  return item.text;
}

test("registration is opt-in and cannot replace existing tool handlers", async t => {
  const client = await connect(t);
  assert.equal(client.getServerCapabilities()?.tools, undefined);
  const server = new Server({ name: "other", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(CallToolRequestSchema, () => ({ content: [] }));
  assert.throws(() => registerExtensionActionMcp(server, { actions: [], request: async () => null }), /tools\/call/);
  server.assertCanSetRequestHandler("tools/list");
});

test("an admitted viewer can discover a configured action but the real HTTP route denies its invocation", async t => {
  const routes: Route[] = [];
  const config: ServerConfig = {
    host: "example.invalid", port: 0, token: "", hostToken: "", configPath: "unused/server.json",
    approval: { mode: "manual", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [],
    readOnly: false, startedAt: 0, tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const tokens = new TokenService(config);
  const unused = (): never => assert.fail("Unexpected route dependency");
  registerCoreRoutes({
    routes, config, tokens, env: new EnvService({ path: "unused/env.json" }), serverVersion: "1", opencodeVersion: "1",
    jsonResponse: (data, status = 200) => Response.json(data, { status }),
    readJsonBody: unused, readOptionalJsonBody: unused, parseOptionalBoolean: unused, ensureWritable: unused,
    buildCapabilities: unused, fetchRuntimeControl: unused, resolveWorkspace: unused, resolveOpencodeDirectory: unused,
    createWorkspaceOpencodeClient: unused, serializeWorkspace: unused, resolveDevLogPath: unused,
  });
  const status = { extensionId: "openai-image-generation", action: "status" };
  const requests: string[] = [];
  const client = await connect(t, {
    actions: [status],
    request: async (path, init) => {
      const url = new URL(path, "https://example.invalid");
      const route = matchRoute(routes, init.method, url.pathname);
      assert.ok(route);
      assert.equal(route.auth, "client");
      const response = await route.handler({
        url, request: new Request(url, init), config, tokens, params: route.params, actor: { type: "remote", scope: "viewer" },
        approvals: new ApprovalService(config.approval), reloadEvents: new ReloadEventStore(), uiControl: new UiControlMailbox(),
      }).catch(error => {
        if (!(error instanceof ApiError)) throw error;
        return Response.json(formatError(error), { status: error.status });
      });
      requests.push(`${init.method} ${path} ${response.status}`);
      return readHostResponse(response);
    },
  });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), [list, call]);
  assert.equal(tools[0].annotations?.readOnlyHint, true);
  assert.deepEqual(requests, []);
  const catalog = JSON.parse(text(await client.callTool({ name: list })));
  assert.equal(catalog.actions.length, 1);
  assert.equal(catalog.actions[0].extensionId, status.extensionId);
  assert.equal(catalog.actions[0].action, status.action);
  assert.equal(catalog.actions[0].inputSchema.type, "object");
  const denied = await client.callTool({ name: call, arguments: status });
  assert.equal(denied.isError, true);
  assert.deepEqual(requests, ["GET /experimental/extensions/actions 200", "POST /experimental/extensions/call 403"]);
});

test("a real server admits one confirmed call and denies subsequent calls over the same MCP connection", { timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "extension-mcp-")));
  let approved = false;
  let calls = 0;
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json",
    logRequests: false, engineAutoUpgrade: false,
    extensionActions: [{
      version: 1, ...echo, title: "Echo", description: "Repeat a message.",
      inputSchema: { type: "object", properties: { payload: { type: "string" } } },
      handle: ({ args }) => ({ ok: true, payload: args.payload, calls: ++calls }),
    }],
    extensionActionAccess: {
      policies: [{ id: "confirm", version: 1, evaluate: () => "ask" }],
      confirm: async (facts, input) => {
        assert.deepEqual(facts, { ...echo, scope: "collaborator" });
        assert.deepEqual(input.args, { payload: "hello" });
        return approved;
      },
    },
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  t.after(async () => {
    await app.stop();
    await rm(root, { recursive: true, force: true });
  });
  const client = await connect(t, {
    actions: [{ ...echo, argumentKeys: ["payload"] }],
    request: async (path, init) => readHostResponse(await fetch(`http://127.0.0.1:${app.port}${path}`, {
      ...init, headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    })),
  });
  const catalog = JSON.parse(text(await client.callTool({ name: list })));
  assert.deepEqual(catalog.actions.map((item: { action: string }) => item.action), ["echo"]);
  const invoke = () => client.callTool({ name: call, arguments: { ...echo, args: { payload: "hello" } } });
  assert.equal((await invoke()).isError, true);
  assert.equal(calls, 0);
  approved = true;
  assert.deepEqual(JSON.parse(text(await invoke())), { ok: true, payload: "hello", calls: 1 });
  approved = false;
  assert.equal((await invoke()).isError, true);
  assert.equal(calls, 1);
});

test("POST sends only configured data, ignores MCP metadata and never forwards host context to the client", async t => {
  const requests: Parameters<ExtensionActionMcpOptions["request"]>[] = [];
  const client = await connect(t, {
    actions: [{ ...echo, argumentKeys: ["payload"] }],
    request: async (...args) => {
      requests.push(args);
      return { ok: true, ...echo, result: "received", context: { directory: "private" } };
    },
  });
  const input = { ...echo, args: { payload: [{ text: "hello" }, null, 0, false] } };
  const reply = await client.callTool({ name: call, arguments: input, _meta: { approvedInChat: true } });
  assert.deepEqual(JSON.parse(text(reply)), { ok: true, ...echo, result: "received" });
  assert.equal(requests.length, 1);
  const signal = requests[0][1].signal;
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(requests, [["/experimental/extensions/call", { method: "POST", body: JSON.stringify(input), signal }]]);
});

test("malformed inputs, authority claims and actions outside the registration snapshot never reach HTTP", async t => {
  const actions = [{ ...echo, argumentKeys: ["payload"] }];
  let requests = 0;
  const client = await connect(t, { actions, request: async () => { requests++; } });
  actions[0].argumentKeys.push("extra");
  actions.push({ ...echo, action: "other", argumentKeys: [] });
  for (const input of [
    {}, { ...echo, extensionId: " " }, { ...echo, action: "other" }, { ...echo, action: "echo " },
    { ...echo, args: [] }, { ...echo, args: null }, { ...echo, args: { extra: "value" } },
    { ...echo, approvedInChat: true }, { ...echo, context: { workspaceId: "other" } },
    { ...echo, method: "PUT", path: "/other" }, { ...echo, headers: {} },
    { ...echo, args: { payload: [{ approvedDriveFile: true }] } },
    { ...echo, args: { payload: { approval: "granted" } } },
    { ...echo, args: { payload: "é".repeat(32 * 1024) } },
  ]) {
    const reply = await client.callTool({ name: call, arguments: input });
    assert.equal(reply.isError, true);
  }
  assert.equal((await client.callTool({ name: list, arguments: { path: "/other" } })).isError, true);
  assert.equal((await client.callTool({ name: "other", arguments: echo })).isError, true);
  assert.equal(requests, 0);
});

test("denial, transport exceptions, malformed replies and oversized output fail without leaking or retrying", async t => {
  const replies = [
    { ok: false, message: "private" }, new Error("private"), null, { result: "private" },
    { ok: true, isError: true, details: "private" }, Response.json({ ok: false }),
    { ok: true, result: "private" + "é".repeat(32 * 1024) },
  ];
  let attempts = 0;
  const client = await connect(t, {
    actions: [echo],
    request: async () => {
      const reply = replies[attempts++];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  });
  for (const _ of replies) {
    const reply = await client.callTool({ name: call, arguments: echo });
    assert.equal(reply.isError, true);
    assert.doesNotMatch(text(reply), /private/);
    assert.ok(text(reply).length < 256);
  }
  assert.equal(attempts, replies.length);
  assert.equal((await client.callTool({ name: list })).isError, true);
});

test("MCP cancellation aborts the ongoing host request", { timeout: 5000 }, async t => {
  const started = Promise.withResolvers<AbortSignal>();
  const client = await connect(t, {
    actions: [echo],
    request: async (_path, { signal }) => {
      started.resolve(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  const controller = new AbortController();
  const pending = client.callTool({ name: call, arguments: echo }, undefined, { signal: controller.signal });
  const signal = await started.promise;
  assert.equal(signal.aborted, false);
  controller.abort();
  await assert.rejects(pending);
  assert.equal(signal.aborted, true);
});
