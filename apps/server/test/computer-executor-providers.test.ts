import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { computerAuthorizeResponseSchema, type ComputerAuthorizeResponse } from "@openwork/types/den/computers";
import { createComputersDen } from "../src/computers/den.js";
import { computerExecutor, createComputerExecutor, type ComputerExecutorProvider, type ComputerExecutorRequest } from "../src/computers/executors/index.js";
import { createComputerService } from "../src/computers/service.js";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";
import plugin, { type HostNativeTool } from "../src/opencode-plugins/openwork-sandbox-v2.js";
import { createSandboxToolsBridge } from "../src/sandbox-tools-bridge.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";
import { computersFixture } from "./fixtures/computers.js";

const target = { id: "build-box", provider: "daytona", externalId: "vm-123" } as const;
const grant = { outcome: "allow", route: "checked", scope: { surface: "whole_vm", folders: ["/workspace"] } };
const allowed = computerAuthorizeResponseSchema.parse({
  decision: grant, connection: { provider: target.provider, externalId: target.externalId },
  computer: {
    id: target.id, provider: target.provider, kind: "registered_vm", label: "Build box", ownerMemberId: "owner",
    availability: "online", state: "ready", lastSeenAt: null, access: null, reach: grant,
  },
});

function fixtureProvider(calls: ComputerExecutorRequest[]): ComputerExecutorProvider {
  return {
    version: 1, key: "private-transport", target: { ...target },
    value: { async run(request) {
      calls.push(request);
      const { connection, call } = request;
      assert.equal(call.tool, "read");
      return {
        content: [{ type: "text", text: `${connection?.externalId}:${call.input.path}` }],
        metadata: { sandbox: true, truncated: false },
      };
    } },
  };
}

async function fixture(t: TestContext, provider?: ComputerExecutorProvider) {
  const directory = await mkdtemp(join(tmpdir(), "computer-executor-"));
  const config = computersFixture(directory);
  t.after(async () => {
    await closeWorkspaceKvStoreForTests(config);
    await rm(directory, { recursive: true, force: true });
  });
  const calls: ComputerExecutorRequest[] = [];
  const actions: unknown[] = [];
  const session = { baseUrl: "https://den.example.test", token: "fixture", orgId: "org" };
  const response: { authorize(): Promise<ComputerAuthorizeResponse> } = { async authorize() { return allowed; } };
  const den = createComputersDen(() => session, {
    async fetch(url, init) {
      if (url.endsWith("/computers")) return Response.json({ computers: [allowed.computer] });
      assert.equal(url, `${session.baseUrl}/v1/computers/${target.id}/authorize`);
      assert.ok(typeof init?.body === "string");
      actions.push(JSON.parse(init.body));
      return Response.json(await response.authorize());
    },
  });
  config.computerExecutors = [provider ?? fixtureProvider(calls)];
  const service = createComputerService(config, den);
  return { config, directory, service, calls, actions, response };
}

test("the routed tool requires engine permission and fresh Den authorization before using a registered executor", async t => {
  const { config, directory, service, calls, actions, response } = await fixture(t);
  const runtime = createLocalSandboxRuntime(config, { settings: async () => ({ useSandbox: false, forceSandbox: false }) });
  const bridge = await createSandboxToolsBridge(config, runtime, service);
  t.after(async () => { await bridge.close(); await runtime.close(); });
  const tools = new Map<string, HostNativeTool>();
  const registration = { async dispose() {} };
  let approve = false;
  const close = await plugin.setup({
    options: { url: bridge.url, token: bridge.token, computers: true }, location: { directory },
    session: { async get() { return { location: { directory } }; }, async hook() { return registration; } },
    tool: {
      async transform(transform) {
        transform({
          list: () => [{ id: "read", name: "read", input: {}, description: "Read", async execute() { assert.fail("Local fallback"); } }],
          remove: id => tools.delete(id), add: tool => tools.set(tool.name, tool),
        });
        return registration;
      },
      async reload() {},
    },
    permission: { async assert(request) {
      assert.equal(request.action, "read");
      assert.deepEqual(request.resources, ["/workspace/notes.txt"]);
      assert.equal(request.metadata.computer, "Build box");
      if (!approve) throw new Error("Permission denied");
    } },
  });
  try {
    const select = tools.get("runs_on");
    const read = tools.get("read");
    assert.ok(select && read);
    const call = { sessionID: "chat", messageID: "message", id: "tool", signal: new AbortController().signal };
    await select.execute({ computer: "Build box" }, call);
    const run = () => read.execute({ path: "notes.txt" }, call);
    await assert.rejects(run(), /Permission denied/);
    assert.equal(actions.length, 0);
    assert.equal(calls.length, 0);

    approve = true;
    response.authorize = async () => ({
      ...allowed, connection: null,
      decision: { outcome: "refuse", code: "organization_off", layer: "organization", message: "Organization refused", changeableBy: "organization_admin" },
    });
    await assert.rejects(run(), /Organization refused/);
    assert.equal(calls.length, 0);
    response.authorize = async () => allowed;
    assert.deepEqual(await run(), {
      content: [{ type: "text", text: "vm-123:/workspace/notes.txt" }],
      metadata: { sandbox: true, truncated: false }, output: {},
    });
    const action = { action: { type: "read", path: "/workspace/notes.txt" } };
    assert.deepEqual(actions, [action, action]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.call, { tool: "read", input: { path: "/workspace/notes.txt", offset: 1, limit: 2000 } });
  } finally { await close(); }
});

test("a changed connection, consent, or selection cannot retarget the approved operation", async t => {
  const { directory, service, calls, response } = await fixture(t);
  await service.selectById(directory, "chat", target.id);
  const binding = await service.binding(directory, "chat");
  assert.ok(binding);
  const input = { path: "notes.txt" };
  const { bindingId } = service.permissions(binding, "read", input);
  const controller = new AbortController();
  const run = () => service.execute(directory, "chat", bindingId, "read", input, controller.signal);
  for (const change of [
    { connection: null },
    { connection: { provider: "freestyle", externalId: target.externalId } },
    { connection: { provider: target.provider, externalId: "vm-456" } },
    { computer: { ...allowed.computer, id: "different" } },
    { computer: { ...allowed.computer, provider: "freestyle" } },
    { decision: { outcome: "allow", route: "direct", scope: null } },
    { decision: { ...grant, scope: { surface: "sandbox", folders: ["/workspace"] } } },
    { decision: { ...grant, scope: { surface: "whole_vm", folders: ["/changed"] } } },
  ]) {
    response.authorize = async () => computerAuthorizeResponseSchema.parse({ ...allowed, ...change });
    await assert.rejects(run(), /Nothing ran/);
  }
  response.authorize = async () => { controller.abort(); return allowed; };
  await assert.rejects(run(), { name: "AbortError" });
  response.authorize = async () => { await service.selectById(directory, "chat", target.id); return allowed; };
  await assert.rejects(service.execute(directory, "chat", bindingId, "read", input, new AbortController().signal), /changed while waiting/);
  assert.deepEqual(calls, []);
});

test("a provider failure is not replayed on a built-in or returned as a raw transport diagnostic", async t => {
  let attempts = 0;
  const provider = fixtureProvider([]);
  provider.value.run = async () => { attempts++; throw new Error("private transport diagnostic"); };
  const { directory, service } = await fixture(t, provider);
  provider.value.run = async () => assert.fail("The original handler must be retained");
  await service.selectById(directory, "chat", target.id);
  const binding = await service.binding(directory, "chat");
  assert.ok(binding);
  const { bindingId } = service.permissions(binding, "read", { path: "notes.txt" });
  await assert.rejects(service.execute(directory, "chat", bindingId, "read", { path: "notes.txt" }, new AbortController().signal),
    /OpenWork doesn't know how the operation ended on Build box/);
  assert.equal(attempts, 1);
});

test("provider keys and computer targets cannot collide or take over reserved routes", () => {
  const provider = fixtureProvider([]);
  for (const key of ["daytona", "freestyle", "openwork_desktop", LOCAL_SANDBOX_PROVIDER]) {
    assert.throws(() => createComputerExecutor([{ ...provider, key }]), /Duplicate|Invalid/);
  }
  for (const id of [THIS_COMPUTER_ID, LOCAL_SANDBOX_ID, "native:build", " "]) {
    assert.throws(() => createComputerExecutor([{ ...provider, target: { ...target, id } }]), /Invalid/);
  }
  assert.throws(() => createComputerExecutor([provider, { ...provider, key: "second" }]), /Duplicate/);
  assert.throws(() => createComputerExecutor([provider, { ...provider, target: { ...target, id: "other" } }]), /Duplicate/);
});

test("a registration is local to one resolver and cannot be selected by its key or a different VM", async () => {
  const calls: ComputerExecutorRequest[] = [];
  const provider = fixtureProvider(calls);
  const resolve = createComputerExecutor([provider]);
  const binding = { id: target.id, kind: "registered_vm", provider: target.provider, label: "Build box", folder: "/workspace" } as const;
  const request: ComputerExecutorRequest = {
    id: target.id, label: binding.label, signal: new AbortController().signal,
    call: { tool: "read", input: { path: "/workspace/notes.txt" } },
    connection: allowed.connection, scope: { surface: "whole_vm", folders: [binding.folder] },
  };
  await assert.rejects(resolve(provider.key, binding).run(request, {}), /can't take work/);
  assert.throws(() => resolve("freestyle", { ...binding, provider: "freestyle" }), /changed while waiting/);
  await assert.rejects(resolve("openwork_desktop").run(request, {}), /hasn't finished connecting/);
  await assert.rejects(computerExecutor("daytona", binding).run(request, { env: {} }), /needs its Daytona key/);
  const other = { ...binding, id: "another" };
  await assert.rejects(resolve("daytona", other).run({ ...request, id: other.id }, { env: {} }), /needs its Daytona key/);
  assert.deepEqual(calls, []);
});
