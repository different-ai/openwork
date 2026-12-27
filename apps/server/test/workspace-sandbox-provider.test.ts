import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFakeProvider } from "../../../packages/sandbox/src/testing/fake-provider.js";
import { defineExtension, type WorkspaceSandboxProvider, type WorkspaceSandboxRequest } from "../src/index.js";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";
import { createSandboxToolsBridge } from "../src/sandbox-tools-bridge.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";
import { computersFixture } from "./fixtures/computers.js";

const platform = { os: "linux", isolation: "vm" } as const;
const target = { version: 1, workspaceId: "alpha", providerId: "lab", revision: "vm-1" } as const;
function provider(output = "guest") {
  const commands: string[] = [];
  const guest = createFakeProvider({
    id: "lab", capabilities: { platform }, onRun: ({ command }) => {
      commands.push(command);
      return { exitCode: 0, stdout: output, stderr: "" };
    },
  });
  return { ...guest, commands };
}

async function fixture(t: TestContext, registration: WorkspaceSandboxProvider) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-guest-")));
  const alpha = join(root, "alpha");
  const beta = join(root, "beta");
  const extra = join(root, "shared");
  await Promise.all([alpha, beta, extra].map(path => mkdir(path)));
  const config = computersFixture(alpha, root);
  config.workspaces = [alpha, beta].map((path, i) => ({
    path, id: i ? "beta" : "alpha", name: "Project", workspaceType: "local", preset: "starter",
  }));
  const mod = defineExtension({ id: "lab-vm", version: 1, contributes: { "sandbox.provider": [registration] } });
  config.sandboxProviders = mod.contributes["sandbox.provider"];
  const other = provider("other workspace");
  const folders: Record<string, string> = {};
  const state = { enabled: true, use: true, scope: "test", folders };
  const runtime = createLocalSandboxRuntime(config, {
    settings: async () => ({ useSandbox: state.use, forceSandbox: false }),
    access: async () => ({ enabled: state.enabled, scope: state.scope }),
    externalDirectories: async () => state.folders,
    provider: async () => other,
  });
  const bridge = await createSandboxToolsBridge(config, runtime);
  t.after(async () => {
    await bridge.close();
    await runtime.close();
    await closeWorkspaceKvStoreForTests(config);
    await rm(root, { recursive: true, force: true });
  });
  const request = (directory: string, name = "shell", input: object = { command: "pwd" }, token = bridge.token) =>
    fetch(bridge.url, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ operation: "execute", directory, name, input, sessionId: "thread" }),
    });
  return { config, runtime, state, request, alpha, beta, extra, other };
}

test("the authenticated sandbox bridge uses the chosen guest only for its workspace and resumes it", async t => {
  const calls: WorkspaceSandboxRequest[] = [];
  const guest = provider();
  const selection = { ...target, async open(request: WorkspaceSandboxRequest) { calls.push(request); return guest; } };
  const { request, alpha, beta, extra, other, runtime, state, config } = await fixture(t, selection);
  selection.open = async () => assert.fail("changed factory");
  config.sandboxProviders = [];
  assert.equal((await request(alpha, "shell", { command: "pwd" }, "invalid")).status, 401);
  assert.equal((await request(extra)).status, 503);
  assert.equal(calls.length, 0);
  assert.equal((await (await request(alpha)).json()).content[0].text, "guest");
  assert.equal((await (await request(beta)).json()).content[0].text, "other workspace");
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0]).sort(), ["egress", "mounts", "signal", "workspaceId"]);
  assert.ok(Object.isFrozen(calls[0]) && Object.isFrozen(calls[0].mounts) && Object.isFrozen(calls[0].mounts[0]));
  assert.equal(calls[0].workspaceId, "alpha");
  assert.equal(calls[0].egress, "none");
  assert.equal(calls[0].mounts[0].hostPath, alpha);
  assert.equal(calls[0].mounts[0].access, "rw");
  const [first] = guest.fake.sandboxes();
  guest.fake.setState(first.id, "stopped");
  assert.equal((await request(alpha, "write", { path: "/note.md", content: "guest note" })).status, 200);
  assert.match((await (await request(alpha, "read", { path: "/note.md" })).json()).content[0].text, /guest note/);
  assert.equal(guest.fake.count("start"), 1);
  assert.equal(guest.fake.count("create"), 1);
  assert.deepEqual(other.commands, ["pwd"]);
  state.folders = { [`${extra}/*`]: "allow" };
  config.readOnly = true;
  const replaced = await (await request(alpha)).json();
  assert.equal(replaced.metadata.sandboxRestarted, true);
  assert.equal(guest.fake.count("destroy"), 1);
  assert.deepEqual(calls[1].mounts.map(m => [m.hostPath, m.access]), [[alpha, "ro"], [extra, "ro"]]);
  await runtime.close();
  assert.equal(guest.fake.count("stop"), 1);
  assert.equal((await request(alpha)).status, 503);
});

test("guest namespaces isolate network modes and identities; revocation stops work", async t => {
  const calls: WorkspaceSandboxRequest[] = [];
  const guest = provider();
  const { request, alpha, runtime, state, other } = await fixture(t, {
    ...target, async open(input) { calls.push(input); return guest; },
  });
  state.enabled = false;
  assert.equal((await request(alpha)).status, 503);
  assert.equal(calls.length, 0);
  state.enabled = true;
  assert.equal((await request(alpha)).status, 200);
  state.scope = "different";
  assert.equal((await request(alpha)).status, 200);
  state.use = false;
  await runtime.executeComputerCall(alpha, { tool: "shell", input: { command: "pwd", cwd: "/" } },
    { sessionID: "chat", signal: new AbortController().signal });
  assert.deepEqual(calls.map(c => c.egress), ["none", "none", "all"]);
  assert.equal(new Set(guest.fake.sandboxes().map(row => row.spec.idempotencyKey)).size, 3);
  state.enabled = false;
  assert.equal((await request(alpha)).status, 503);
  assert.deepEqual(guest.commands, ["pwd", "pwd", "pwd"]);
  assert.equal(other.fake.count("create"), 0);
});

test("a revoked factory cannot allocate; an unrelated guest cannot be destroyed", async t => {
  const guest = provider();
  const stale = guest.fake.seed({ idempotencyKey: "somewhere-else", state: "running" });
  let attempt = 0;
  const { state, request, alpha, other } = await fixture(t, {
    ...target, async open() {
      if (!attempt++) state.enabled = false;
      return { ...guest, find: async () => guest.find({ idempotencyKey: stale.spec.idempotencyKey }) };
    },
  });
  assert.equal((await request(alpha)).status, 503);
  assert.equal(guest.fake.count("find"), 0);
  state.enabled = true;
  assert.equal((await request(alpha)).status, 503);
  assert.equal(guest.fake.count("destroy"), 0);
  assert.equal(guest.fake.count("create"), 0);
  assert.deepEqual(other.commands, []);
});

test("a warm guest rechecks access after inspection before dispatching another command", async t => {
  const guest = provider();
  const { state, request, alpha } = await fixture(t, {
    ...target, async open() {
      return { ...guest, async inspect(handle) {
        state.enabled = false;
        return guest.inspect(handle);
      } };
    },
  });
  assert.equal((await request(alpha)).status, 200);
  assert.equal((await request(alpha)).status, 503);
  assert.deepEqual(guest.commands, ["pwd"]);
  assert.equal(guest.fake.count("destroy"), 1);
});

test("invalid registrations, unsupported guests and failures never switch to the default provider", async t => {
  let attempts = 0;
  let runs = 0;
  const guest = createFakeProvider({ id: "lab", capabilities: { platform }, onRun() { runs++; throw new Error("private detail"); } });
  const registration: WorkspaceSandboxProvider = {
    ...target, async open() {
      if (++attempts === 1) return createFakeProvider({ id: "different", capabilities: { platform } });
      if (attempts === 2) return createFakeProvider({ id: "lab" });
      if (attempts === 3) throw new Error("private detail");
      return guest;
    },
  };
  const { config, request, alpha, other } = await fixture(t, registration);
  for (const sandboxProviders of [[registration, registration], [{ ...registration, workspaceId: "*" }], [{ ...registration, revision: "" }]]) {
    assert.throws(() => createLocalSandboxRuntime({ ...config, sandboxProviders }), /Invalid|Duplicate/);
  }
  for (let i = 0; i < 4; i++) {
    const response = await request(alpha);
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /private detail/);
  }
  assert.equal(attempts, 4);
  assert.equal(runs, 1);
  assert.equal(other.fake.count("create"), 0);
});
