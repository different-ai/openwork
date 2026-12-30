import assert from "node:assert/strict";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serveModuleTools } from "../src/module-tool-mcp.ts";

type Options = Parameters<typeof serveModuleTools>[0];
const identity = { org: "org_1", member: "user_1", actor: "agent_1", app: "dev-test", kind: "agent" as const };
const grant = { source: "meetings", export: "searchMeetings", action: "rpc-meetings.search-meetings@1" };
const inputSchema = {
  type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false,
};
const op = {
  ...grant, tool: true, title: "Search meetings", schema: inputSchema, visibility: "external", permission: grant.action,
};
const tool = { name: "meetings_searchMeetings", arguments: { query: "color" } };
const secret = "private-profile-token";
const unavailable = /approved module tool is unavailable/;

async function fixture(t: TestContext, grants: Options["grants"] = [grant]) {
  const calls: Parameters<Options["client"]["call"]>[] = [];
  const reads: Array<AbortSignal | undefined> = [];
  const state: { catalog: unknown; reply: Options["client"]["call"] } = {
    catalog: { identity, operations: [op] },
    reply: async () => ({ matches: ["teal"] }),
  };
  const service = await serveModuleTools({
    identity: { ...identity }, grants,
    client: {
      async discover(signal) {
        reads.push(signal);
        return state.catalog;
      },
      call(...args) {
        calls.push(args);
        return state.reply(...args);
      },
    },
  });
  t.after(() => service.close());
  const url = new URL("/mcp", service.origin);
  const headers = { authorization: "Bearer " + service.token, accept: "application/json, text/event-stream", "content-type": "application/json" };
  const client = new Client({ name: "test", version: "1" });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return { client, state, calls, reads, service, url, headers };
}

test("the SDK lists just the approved marked export and forwards typed arguments and a distinct request ID for every read", async t => {
  const f = await fixture(t);
  f.state.catalog = { identity, operations: [
    { ...op, action: "rpc-meetings.remove@1", export: "remove", title: secret },
    { ...op, action: "gateway.chat@1", tool: false, title: secret },
    { ...op, output: { private: secret } },
  ] };
  const { tools } = await f.client.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0]?.name, tool.name);
  assert.equal(tools[0]?.title, op.title);
  assert.equal(tools[0]?.annotations?.readOnlyHint, true);
  assert.deepEqual(tools[0]?.inputSchema, inputSchema);
  assert.ok(!JSON.stringify(tools).includes(secret));
  for (let i = 0; i < 2; i++) {
    const result = await f.client.callTool(tool);
    assert.deepEqual(result.content, [{ type: "text", text: '{"matches":["teal"]}' }]);
    const [action, values, options] = f.calls[i];
    assert.equal(action, grant.action);
    assert.deepEqual(values, tool.arguments);
    assert.match(options.request, /^[a-f0-9-]{36}$/);
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.notEqual(f.calls[0][2].request, f.calls[1][2].request);
  assert.equal(f.reads.length, 3);
  await assert.rejects(f.client.callTool({ ...tool, name: "meetings_remove" }), unavailable);
  assert.equal(f.calls.length, 2);
});

test("unmarked, mismatched and revoked exports disappear from fresh discovery and cannot run by stale name", async t => {
  const f = await fixture(t);
  assert.equal((await f.client.listTools()).tools.length, 1);
  for (const operations of [[], [{ ...op, tool: false }], [{ ...op, source: "org" }], [{ ...op, export: "other" }]]) {
    f.state.catalog = { identity, operations };
    assert.deepEqual((await f.client.listTools()).tools, []);
    await assert.rejects(f.client.callTool(tool), unavailable);
  }
  assert.equal(f.calls.length, 0);
});

test("every identity field and membership expiry are checked before the catalog and call", async t => {
  const f = await fixture(t);
  for (const change of [{ app: "other" }, { actor: "other" }, { member: "other" }, { org: "other" }, { kind: "person" }]) {
    f.state.catalog = { identity: { ...identity, ...change }, operations: [op] };
    await assert.rejects(f.client.listTools(), unavailable);
    await assert.rejects(f.client.callTool(tool), unavailable);
  }
  f.state.catalog = { identity, expires: Date.now() - 1, operations: [op] };
  await assert.rejects(f.client.callTool(tool), unavailable);
  assert.equal(f.calls.length, 0);
});

test("ambiguous or malformed discovery replies do not reach the tool host", async t => {
  const f = await fixture(t);
  for (const operations of [
    [op, op], null, [null], [{ ...op, title: "" }], [{ ...op, visibility: "internal" }],
    [{ ...op, permission: "other" }], [{ ...op, schema: { type: "array", additionalProperties: false } }],
    [{ ...op, schema: { ...inputSchema, additionalProperties: true } }],
  ]) {
    f.state.catalog = { identity, operations };
    await assert.rejects(f.client.listTools(), unavailable);
    await assert.rejects(f.client.callTool(tool), unavailable);
  }
  assert.equal(f.calls.length, 0);
});

test("only unique typed approvals may be installed and the running grant snapshot is immutable", async t => {
  const client = { discover: async () => ({}), call: async () => null };
  for (const grants of [[], [grant, grant], [{ ...grant, source: "../invalid" }], [{ ...grant, action: "gateway.chat@1" }]]) {
    await assert.rejects(serveModuleTools({ client, identity, grants }), unavailable);
  }
  await assert.rejects(serveModuleTools({ client, identity: { ...identity, actor: identity.member }, grants: [grant] }), unavailable);
  const mutable = { ...grant };
  const f = await fixture(t, [mutable]);
  mutable.export = "changed";
  assert.equal((await f.client.listTools()).tools[0]?.name, tool.name);
});

test("tool names are stable, compact and distinct when source names require shortening", async t => {
  const source = "long-project-" + "a".repeat(43);
  const grants = ["selectOne", "selectTwo"].map(name => ({ source, export: name, action: "rpc-" + source + "." + name.toLowerCase() + "@1" }));
  const f = await fixture(t, grants);
  f.state.catalog = { identity, operations: grants.map(row => ({ ...op, ...row, permission: row.action })) };
  const names = async () => (await f.client.listTools()).tools.map(t => t.name);
  const first = await names();
  assert.equal(new Set(first).size, 2);
  assert.ok(first.every(name => /^[a-zA-Z0-9_]{1,44}$/.test(name)));
  assert.deepEqual(await names(), first);
});

test("the relay authenticates the exact endpoint, rejects browser origins, and bounds the request body", async t => {
  const { service, url, headers, reads, calls } = await fixture(t);
  assert.match(service.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(service.token, /^[\w-]{43}$/);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const send = (extra: Record<string,string>, data = body) => fetch(url, { method: "POST", body: data, headers: { ...headers, ...extra } });
  assert.equal((await send({ authorization: "" })).status, 401);
  assert.equal((await send({ authorization: "Bearer " + "x".repeat(43) })).status, 401);
  assert.equal((await send({ origin: service.origin })).status, 403);
  assert.equal((await send({ origin: "null" })).status, 403);
  assert.equal((await fetch(url + "?x=1", { method: "POST", headers, body })).status, 404);
  assert.equal((await fetch(url, { headers })).status, 405);
  const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(url, { headers: { ...headers, host: "localhost:" + url.port }, method: "POST" }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
    req.end(body);
  });
  assert.equal(wrongHost, 403);
  assert.equal((await send({}, "a".repeat(1_048_577))).status, 413);
  assert.equal((await send({}, "bad-json")).status, 400);
  assert.equal(reads.length, 0);
  assert.equal(calls.length, 0);
});

test("errors, oversized tool results and relay credentials never become model output", async t => {
  const f = await fixture(t);
  for (const reply of [async () => { throw new Error(secret) }, async () => "x".repeat(262_145), async () => f.service.token]) {
    f.state.reply = reply;
    await assert.rejects(f.client.callTool(tool), error => {
      assert.ok(error instanceof Error && unavailable.test(error.message));
      assert.ok(!error.message.includes(secret) && !error.message.includes(f.service.token));
      return true;
    });
  }
});

test("an SDK cancellation notification aborts the corresponding operation and the next call still works", { timeout: 6_000 }, async t => {
  const f = await fixture(t);
  const start = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  f.state.reply = async (_, __, { signal }) => {
    start.resolve();
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    stopped.resolve();
    signal.throwIfAborted();
  };
  const controller = new AbortController();
  const result = f.client.callTool(tool, undefined, { signal: controller.signal });
  await start.promise;
  controller.abort();
  await assert.rejects(result);
  await stopped.promise;
  f.state.reply = async () => "done";
  assert.deepEqual((await f.client.callTool(tool)).content, [{ type: "text", text: '"done"' }]);
});

test("closing the relay aborts in-flight work and permanently retires the local bearer", { timeout: 6_000 }, async t => {
  const f = await fixture(t);
  const start = Promise.withResolvers<AbortSignal>();
  f.state.reply = async (_, __, { signal }) => {
    start.resolve(signal);
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    signal.throwIfAborted();
  };
  const result = assert.rejects(f.client.callTool(tool));
  const signal = await start.promise;
  await f.service.close();
  await result;
  assert.equal(signal.aborted, true);
  await assert.rejects(fetch(f.url, { headers: f.headers }));
});
