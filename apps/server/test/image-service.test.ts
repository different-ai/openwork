import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { encode } from "fast-png";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createImageBudget, openImageBudget, defineExtension, registerExtensionActionMcp, startEmbeddedServer, type ImageMeter, type ImageProvider } from "../src/index.js";
import { createExperimentalExtensionActions } from "../src/extensions/index.js";
import { EnvService } from "../src/env-file.js";
import { readHostResponse } from "../src/host-response.js";

const png = Buffer.from(encode({ width: 1, height: 1, channels: 4, data: Uint8Array.of(4, 5, 6, 255) }));
const target = { extensionId: "openai-image-generation", action: "image_generate" };
const provider: ImageProvider = {
  version: 1, key: "studio", model: "local/png", priceMicroUsd: 0,
  ready: async () => true, generate: async () => png,
};

async function fixture(t: TestContext, image: ImageProvider, meter?: ImageMeter, blockFileWrites = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "image-service-")));
  const dir = join(root, "project");
  await mkdir(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({
    OPENWORK_DATA_DIR: root, OPENWORK_RUNTIME_DB: join(root, "runtime.sqlite"), OPENWORK_TOKEN_STORE: join(root, "tokens.json"),
    OPENCODE_DB: join(root, "history.db"), OPENWORK_ENGINE_V2_PREVIEW: "0",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let allowed = true;
  const extension = defineExtension({ id: "local", version: 1, contributes: { "models.image": [image] } });
  const app = await startEmbeddedServer({
    configPath: join(root, "server.json"), workspaces: [dir], host: "127.0.0.1", port: 0, engineAutoUpgrade: false,
    approvalMode: "auto", logRequests: false, imageProviders: extension.contributes["models.image"], imageMeter: meter,
    permissionPolicies: blockFileWrites ? {
      "server.approval": [{ version: 1, id: "locked", evaluate: ({ action }) => action === "workspace.file.write" ? "deny" : "pass" }],
    } : undefined,
    extensionActionAccess: { policies: [{ version: 1, id: "gate", evaluate: () => allowed ? "pass" : "deny" }] },
  });
  t.after(() => app.stop());
  const headers = { authorization: `Bearer ${app.config.token}`, "content-type": "application/json" };
  const request = (path: string, init: RequestInit) => fetch(app.url + path, { ...init, headers });
  function generate(filename: string, context = {}) {
    return request("/experimental/extensions/call", {
      method: "POST", body: JSON.stringify({ ...target, args: { prompt: "a tree", filename }, context, approved: true }),
    });
  }
  return { app, request, generate, dir, root, block: () => { allowed = false; } };
}

test("file approval rules run before automatic image generation and budget reservations", async t => {
  let attempts = 0;
  const { generate } = await fixture(t, {
    ...provider, priceMicroUsd: 20_000, async generate() { attempts++; return png; },
  }, { async reserve() { attempts++; return { async finish() {} }; } }, true);
  assert.equal((await generate("blocked")).status, 403);
  assert.equal(attempts, 0);
});

test("a real MCP call uses one installed image provider, one reservation and a verified original", async t => {
  let calls = 0;
  const ledger: unknown[] = [];
  const selection = {
    ...provider, priceMicroUsd: 20_000, async generate(input: Parameters<ImageProvider["generate"]>[0]) {
      calls++;
      assert.deepEqual(Object.keys(input).sort(), ["prompt", "requestId", "signal"]);
      assert.equal(input.prompt, "a tree");
      assert.ok(Object.isFrozen(input));
      return png;
    },
  };
  const { app, request, generate, dir, block } = await fixture(t, selection, {
    async reserve(charge) {
      ledger.push(charge);
      return { async finish(outcome) { ledger.push(outcome); } };
    },
  });
  selection.priceMicroUsd = 3;
  selection.generate = async () => assert.fail("changed after registration");
  const server = new Server({ name: "host", version: "1" });
  registerExtensionActionMcp(server, {
    actions: [{ ...target, argumentKeys: ["prompt", "filename"] }],
    request: async (path, init) => readHostResponse(await request(path, init)),
  });
  const client = new Client({ name: "agent", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  t.after(async () => { await client.close(); await server.close(); });
  const list = await client.callTool({ name: "openwork_extension_actions" });
  assert.match(JSON.stringify(list), /local\/png/);
  const reply = await client.callTool({
    name: "openwork_extension_call", arguments: { ...target, args: { prompt: "a tree", filename: "../tree" } },
  });
  const [entry] = CallToolResultSchema.parse(reply).content;
  assert.equal(entry.type, "text");
  const { result } = JSON.parse(entry.text);
  assert.equal(result.path, "artifacts/tree.png");
  assert.deepEqual(await readFile(join(dir, result.path)), png);
  assert.equal(result.priceMicroUsd, 20_000);
  assert.deepEqual(ledger, [{
    requestId: result.requestId, workspaceId: app.config.workspaces[0].id, priceMicroUsd: 20_000,
    provider: "studio", model: "local/png",
  }, "generated"]);
  assert.equal((await generate("tree")).status, 409);
  assert.equal((await generate("other", { workspaceId: "unknown" })).status, 400);
  app.config.readOnly = true;
  assert.equal((await generate("other")).status, 403);
  app.config.readOnly = false;
  app.config.approval.mode = "manual";
  app.config.approval.timeoutMs = 20;
  assert.equal((await generate("other")).status, 403);
  app.config.approval.mode = "auto";
  block();
  assert.equal((await generate("other")).status, 403);
  assert.equal(calls, 1);
  assert.equal(ledger.length, 2);
  assert.deepEqual(await readdir(join(dir, "artifacts")), ["tree.png"]);
});

test("paid requests fail closed and distinguish refusal, uncertain usage and a failed settlement", async t => {
  let mode = "denied";
  let calls = 0;
  const receipts: string[] = [];
  const { generate, dir, block } = await fixture(t, {
    ...provider, priceMicroUsd: 1, async generate() {
      calls++;
      if (mode === "provider") throw new Error("private provider diagnostic");
      if (mode === "truncated") return png.subarray(0, -1);
      if (mode === "corrupt") { const bytes = Buffer.from(png); bytes[45] ^= 1; return bytes; }
      return png;
    },
  }, {
    async reserve() {
      if (mode === "denied") return null;
      if (mode === "offline") throw new Error("private diagnostic");
      if (mode === "revoked") block();
      return { async finish(outcome) { receipts.push(outcome); if (mode === "settle") throw new Error("private diagnostic"); } };
    },
  });
  for (const [name, status] of Object.entries({ denied: 403, offline: 503, provider: 502, truncated: 502, corrupt: 502, settle: 503, revoked: 403 })) {
    mode = name;
    const response = await generate("try");
    assert.equal(response.status, status, name);
    assert.doesNotMatch(await response.text(), /private/);
    assert.deepEqual(await readdir(join(dir, "artifacts")), []);
  }
  assert.deepEqual(receipts, ["unknown", "unknown", "unknown", "generated", "not_dispatched"]);
  assert.equal(calls, 4);
});

test("cancellation keeps an unknown charge and a linked destination cannot dispatch", async t => {
  const dispatched = Promise.withResolvers<void>();
  const receipts: string[] = [];
  const image = {
    ...provider, priceMicroUsd: 1, generate: async () => { dispatched.resolve(); return new Promise<never>(() => {}); },
  };
  const meter: ImageMeter = { reserve: async () => ({ finish: async result => { receipts.push(result); } }) };
  const { app, dir, root, generate } = await fixture(t, image, meter);
  const controller = new AbortController();
  const action = createExperimentalExtensionActions([], [image], meter);
  const pending = action.call(app.config, new EnvService(), { ...target, args: { prompt: "test" } }, undefined, controller.signal);
  await dispatched.promise;
  controller.abort();
  await assert.rejects(pending, { code: "request_aborted" });
  assert.deepEqual(receipts, ["unknown"]);
  await rm(join(dir, "artifacts"), { recursive: true });
  await symlink(root, join(dir, "artifacts"), "dir");
  assert.equal((await generate("linked")).status, 409);
  assert.deepEqual(receipts, ["unknown"]);
});

test("provider selection rejects ambiguity, missing metering and invalid quotes", () => {
  for (const priceMicroUsd of [1, NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createExperimentalExtensionActions([], [{ ...provider, priceMicroUsd }]), /meter|models.image/);
  }
  assert.throws(() => createExperimentalExtensionActions([], [provider, { ...provider, key: "other" }]), /only one/);
});

test("overlapping HTTP calls cannot exceed the workspace cap, including a failed local save", async t => {
  const entered = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let calls = 0;
  const { app, generate, dir, root } = await fixture(t, {
    ...provider, priceMicroUsd: 20_000, async generate() {
      calls++;
      entered.resolve();
      await proceed.promise;
      return png;
    },
  }, { reserve: (charge, signal) => ledger.meter.reserve(charge, signal) });
  const path = join(root, "ledger.db");
  const id = app.config.workspaces[0].id;
  await createImageBudget(path, { [id]: 20_000 });
  const ledger = await openImageBudget(path);
  const pending = generate("first");
  await entered.promise;
  assert.equal(ledger.balance(id)?.heldMicroUsd, 20_000);
  assert.equal((await generate("second")).status, 403);
  await rm(join(dir, "artifacts", "first.png"));
  proceed.resolve();
  assert.equal((await pending).status, 409);
  assert.equal((await generate("third")).status, 403);
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(join(dir, "artifacts")), []);
  ledger.close();
  const restarted = await openImageBudget(path);
  t.after(restarted.close);
  assert.deepEqual(restarted.balance(id), { limitMicroUsd: 20_000, heldMicroUsd: 0, chargedMicroUsd: 20_000, availableMicroUsd: 0 });
  assert.equal((await readFile(path)).includes("a tree"), false);
});

test("cancel while reserving releases a late hold once without invoking the provider", async t => {
  const events: string[] = [];
  const ready = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const meter: ImageMeter = {
    async reserve() {
      ready.resolve();
      await release.promise;
      return { async finish(outcome) { events.push(outcome); done.resolve(); } };
    },
  };
  const image = { ...provider, priceMicroUsd: 1, async generate() { events.push("dispatch"); return png; } };
  const { app, dir } = await fixture(t, image, meter);
  const controller = new AbortController();
  const { call } = createExperimentalExtensionActions([], [image], meter);
  const pending = call(app.config, new EnvService(), { ...target, args: { prompt: "test" } }, undefined, controller.signal);
  await ready.promise;
  controller.abort();
  await assert.rejects(pending, { code: "request_aborted" });
  assert.deepEqual(await readdir(join(dir, "artifacts")), []);
  release.resolve();
  await done.promise;
  assert.deepEqual(events, ["not_dispatched"]);
});

test("the built-in adapter goes through the same image checks and keeps its credential inside the host", async t => {
  const { app, dir } = await fixture(t, provider);
  const env = new EnvService();
  env.list = async () => [{ key: "OPENWORK_OPENAI_IMAGE_API_KEY", value: "fixture-only", updatedAt: 0 }];
  let valid = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.openai.com/v1/images/generations");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture-only");
    assert.equal(init.redirect, "error");
    return Response.json({ data: [{ b64_json: valid ? png.toString("base64") : "YQ==" }] });
  });
  const { call } = createExperimentalExtensionActions();
  const input = { ...target, args: { prompt: "test" } };
  await assert.rejects(call(app.config, env, input), { code: "image_invalid" });
  valid = true;
  const reply = await call(app.config, env, input);
  assert.doesNotMatch(JSON.stringify(reply), /fixture-only/);
  assert.deepEqual(await readFile(join(dir, "artifacts/test.png")), png);
});
