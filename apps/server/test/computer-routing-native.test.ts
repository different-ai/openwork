import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { z } from "zod";
import type { AgentPermissionRule } from "../src/agent-permission-engine.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { serve } from "../src/serve-node.js";
import { computerBridgeFixture, computersFixture } from "./fixtures/computers.js";
import { createComputerService } from "../src/computers/service.js";
import { nativeAccess } from "../src/computers/native-access.js";
import { runChatCommand } from "../../../packages/cli/src/terminal/chat.mjs";
import { randomUUID } from "node:crypto";
import { nativeShellLabel, type NativeRunInput } from "../src/computers/native-chat.js";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";
import { createSandboxToolsBridge } from "../src/sandbox-tools-bridge.js";

const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
const pendingSchema = z.object({ data: z.array(z.object({
  id: z.string(), action: z.string(), resources: z.array(z.string()), save: z.array(z.string()), sessionID: z.string(),
  source: z.object({ type: z.literal("tool"), messageID: z.string(), id: z.string() }), metadata: z.record(z.string(), z.unknown()).optional(),
})) });
const model = { providerID: "native_fixture", id: "gpt-fixture" };
const requestSchema = z.object({
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
  messages: z.array(z.unknown()),
});
type ModelToolCall = { id: string; name: string; input: unknown };

async function startEngine(root: string, directory: string, bridge: { url: string; token: string }, nextTool: (body: z.infer<typeof requestSchema>) => ModelToolCall | undefined, rules: AgentPermissionRule[] = []) {
  const plugins = join(root, "plugins");
  const home = join(root, "home");
  await mkdir(plugins);
  await mkdir(home);
  const previousPluginDir = process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR;
  for (const name of ["openwork-context-v2", "openwork-mcp-results-v2", "openwork-mcp-readiness-v2", "openwork-visible-reasoning-v2", "openwork-auto-route-v2", "openwork-provider-keys-v2", "openwork-agent-permissions-v2", "openwork-sandbox-v2", "openwork-private-values-v2"]) {
    const source = new URL(`../src/opencode-plugins/${name}.ts`, import.meta.url).href;
    await writeFile(join(plugins, `${name}.js`), `export { default } from ${JSON.stringify(source)};\n`);
  }
  const inference = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    const tool = nextTool(requestSchema.parse(await request.json()));
    const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: tool.id, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] } : { role: "assistant", content: "Done." };
    const chunk = (value: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: model.id, choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk(delta, null) + chunk({}, tool ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = plugins;
  let engine: Awaited<ReturnType<typeof createManagedOpencodeV2Server>> | undefined;
  const close = async () => {
    if (previousPluginDir === undefined) delete process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR;
    else process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = previousPluginDir;
    try { await engine?.close(); } finally { await inference.stop(); }
  };
  try {
    const native = engine = await createManagedOpencodeV2Server({
      bin: binary, rootDir: join(root, "engine"), historyDatabase: join(root, "history.db"), contextTools: { ...bridge, sandbox: bridge },
      agentPermissions: async () => ({ rules, organizationMcp: {} }),
      env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" },
    });
    await native.injectProvider({ id: model.providerID, name: "Native regression fixture", package: "@opencode/ai/providers/openai-compatible", baseUrl: `http://127.0.0.1:${inference.port}/v1`, apiKey: "fixture-not-a-key", models: [{ id: model.id, name: model.id, config: { tool_call: true, limit: { context: 128_000, output: 4_096 } } }] });
    await until(async () => JSON.stringify((await native.fetchJson("/api/model", { directory })).json).includes(model.id), "fixture model was not listed");
    return { native, close };
  } catch (error) {
    await close();
    throw error;
  }
}

for (const personal of [false, true]) test(`the real native engine asks before routed shell execution (${personal ? "personal computer" : "registered VM"})`, { timeout: 90_000 }, async t => {
  try { await access(binary); } catch { t.skip("needs: pinned OpenCode V2 binary; set OPENWORK_TEST_OPENCODE2"); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), "computer-routing-native-")));
  const directory = join(root, "workspace");
  const sentinel = join(directory, "local-shell.txt");
  await mkdir(directory);
  const f = await computerBridgeFixture(computersFixture(directory, root), personal);
  let command = "touch local-shell.txt";
  let requests = 0;
  let stop: (() => Promise<void>) | undefined;
  try {
    const { native, close } = await startEngine(root, directory, f.bridge, body => {
      if (requests++ !== 0) return undefined;
      assert.ok(body.tools?.some(tool => tool.function.name === "shell"), "shell not offered");
      return { id: "fixture-shell", name: "shell", input: { command } };
    });
    stop = close;
    for (const scenario of ["reject", "once", "changed", "deny", "complex"]) {
      requests = 0;
      const before = f.dispatched.length;
      const approval = { action: "shell", resource: "*", effect: "ask" };
      const permissions = scenario === "deny"
        ? [approval, { action: "shell", resource: "printf *", effect: "allow" }, { action: "shell", resource: "touch *", effect: "deny" }]
        : scenario === "complex" ? [approval, { action: "shell", resource: "printf *", effect: "allow" }] : [approval];
      command = scenario === "deny" ? "printf draft && touch local-shell.txt" : scenario === "complex" ? `printf '*%s' "$(touch local-shell.txt)"` : "touch local-shell.txt";
      const create = await native.fetchJson("/api/session", { directory, method: "POST", body: { title: "Routed approval witness", location: { directory }, model, permissions } });
      assert.equal(create.status, 200, JSON.stringify(create.json));
      const sessionID = z.object({ data: z.object({ id: z.string() }) }).parse(create.json).data.id;
      assert.match(await f.service.select(directory, sessionID, "Build box"), /now runs on Build box/);
      const prompt = await native.fetchJson(`/api/session/${sessionID}/prompt`, { method: "POST", directory, body: { text: "Exercise the shell fixture." } });
      assert.equal(prompt.status, 200, JSON.stringify(prompt.json));
      const pending = async () => {
        const response = await native.fetchJson(`/api/session/${sessionID}/permission`, { directory });
        assert.equal(response.status, 200, JSON.stringify(response.json));
        return pendingSchema.parse(response.json).data;
      };
      const messages = async () => JSON.stringify((await native.fetchJson(`/api/session/${sessionID}/message`, { directory })).json);
      if (scenario !== "deny") {
        const waiting = await until(async () => (await pending())[0], async () => `no ${scenario} permission: ${await messages()} ${native.stderr.slice(-1800)}`);
        assert.equal(waiting.action, "shell");
        assert.equal(waiting.sessionID, sessionID);
        assert.deepEqual(waiting.resources, [command]);
        assert.deepEqual(waiting.save, scenario === "complex" ? [] : ["touch *"]);
        assert.equal(waiting.source.id, "fixture-shell");
        assert.equal(f.dispatched.length, before);
        await assert.rejects(access(sentinel), { code: "ENOENT" });
        if (scenario === "changed") assert.match(await f.service.select(directory, sessionID, "Second box"), /now runs on Second box/);
        const decision = scenario === "reject" || scenario === "complex" ? "reject" : "once";
        const reply = await native.fetchJson(`/api/session/${sessionID}/permission/${waiting.id}/reply`, { method: "POST", directory, body: { decision } });
        assert.equal(reply.status, 204, JSON.stringify(reply.json));
      }
      const settled = await until(async () => {
        const state = await messages();
        if (scenario === "reject" || scenario === "complex") return state.includes("declined") ? state : undefined;
        return state.includes('"finish":"stop"') ? state : undefined;
      }, async () => `shell never settled for ${scenario}: ${await messages()} ${native.stderr.slice(-1800)}`);
      assert.deepEqual(await pending(), []);
      assert.equal(f.dispatched.length, before + (scenario === "once" ? 1 : 0));
      if (scenario === "once") assert.match(settled, /remote shell ran/);
      if (scenario === "changed") assert.match(settled, /computer changed while waiting for approval/);
      if (scenario === "deny") assert.match(settled, /"type":"permission\.rejected","message":"Permission denied: shell"/);
      await assert.rejects(access(sentinel), { code: "ENOENT" });
    }
  } finally {
    await stop?.(); await f.close(); await rm(root, { recursive: true, force: true });
  }
});

test("a picker-bound Native shell asks for every command with its computer and working directory", { timeout: 90_000 }, async t => {
  try { await access(binary); } catch { t.skip("needs: pinned OpenCode V2 binary; set OPENWORK_TEST_OPENCODE2"); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), "computer-native-shell-")));
  const directory = join(root, "workspace");
  const workdir = join(root, "native projects");
  const file = "local-shell.txt";
  await mkdir(directory);
  await mkdir(workdir);
  const config = computersFixture(directory, root);
  const target = {
    id: `rdv_${"1".repeat(26)}`, grantId: "de305d54-75b4-431b-adb2-eb6b9e546014", label: "Build laptop", platform: "darwin",
  };
  const label = nativeShellLabel(target.label);
  const dispatched: unknown[] = [];
  const service = createComputerService(config, {
    async status() { return "enabled"; },
    async listComputers() { return { status: "enabled", computers: [] }; },
    async authorize() { throw new Error("Native shell must not authorize the VM lane"); },
    async nativeTargets() { return [target]; },
    async runNative(id, grantId, call: NativeRunInput) {
      dispatched.push({ id, grantId, call });
      return { output: "Native shell ran on the build laptop.", exitCode: 0, truncated: false };
    },
  });
  const runtime = createLocalSandboxRuntime(config, { settings: async () => ({ useSandbox: false, forceSandbox: false }) });
  const bridge = await createSandboxToolsBridge(config, runtime, service);
  const command = `  touch ${file}  `;
  const input = { command, workdir, timeout: 2400 };
  const plan: ModelToolCall[] = [
    { id: "first-native-shell", name: "shell", input },
    { id: "second-native-shell", name: "shell", input },
    { id: "return-to-local", name: "runs_on", input: { computer: "this computer" } },
    { id: "local-shell", name: "shell", input: { command: `touch ${file}`, workdir: directory } },
  ];
  let request = 0;
  let stop: (() => Promise<void>) | undefined;
  try {
    const { native, close } = await startEngine(root, directory, bridge, body => {
      const next = plan[request++];
      const names = body.tools?.map(tool => tool.function.name);
      if (next) assert.ok(names?.includes(next.name), `${next.name} not offered`);
      if (next?.id === "first-native-shell") {
        for (const id of ["read", "write", "edit", "grep", "glob", "patch"]) assert.ok(!names?.includes(id), `${id} incorrectly offered for Native shell`);
        assert.match(JSON.stringify(body.messages), /Use the `shell` tool for commands and file operations/);
      }
      return next;
    });
    stop = close;
    const created = await native.fetchJson("/api/session", { directory, method: "POST", body: {
      title: "Native shell dispatch", location: { directory }, model,
      permissions: [{ action: "shell", resource: "*", effect: "allow" }],
    } });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const sessionID = z.object({ data: z.object({ id: z.string() }) }).parse(created.json).data.id;
    assert.equal((await service.selectById(directory, sessionID, `native:${target.id}`)).selected, true);
    const prompt = await native.fetchJson(`/api/session/${sessionID}/prompt`, { method: "POST", directory, body: { text: "Exercise the shell and switch back to this computer." } });
    assert.equal(prompt.status, 200, JSON.stringify(prompt.json));
    const pending = async () => pendingSchema.parse((await native.fetchJson(`/api/session/${sessionID}/permission`, { directory })).json).data;
    const messages = async () => JSON.stringify((await native.fetchJson(`/api/session/${sessionID}/message`, { directory })).json);
    for (const [count, id] of ["first-native-shell", "second-native-shell"].entries()) {
      const waiting = await until(async () => (await pending()).find(item => item.source.id === id), async () => `no confirmation for ${id}: ${await messages()} ${native.stderr.slice(-1800)}`);
      assert.equal(waiting.action, "shell");
      assert.equal(waiting.sessionID, sessionID);
      assert.deepEqual(waiting.resources, [command, command.trim(), `Working directory: ${JSON.stringify(workdir)}`]);
      assert.deepEqual(waiting.save, []);
      assert.equal(waiting.metadata?.computer, label);
      assert.equal(waiting.metadata?.command, command);
      assert.equal(waiting.metadata?.cwd, workdir);
      assert.equal(dispatched.length, count);
      await assert.rejects(access(join(directory, file)), { code: "ENOENT" });
      await assert.rejects(access(join(workdir, file)), { code: "ENOENT" });
      const reply = await native.fetchJson(`/api/session/${sessionID}/permission/${waiting.id}/reply`, { method: "POST", directory, body: { decision: "once" } });
      assert.equal(reply.status, 204, JSON.stringify(reply.json));
    }
    const settled = await until(async () => {
      const state = await messages();
      return state.includes('"finish":"stop"') ? state : undefined;
    }, async () => `shell never settled: ${await messages()} ${native.stderr.slice(-1800)}`);
    assert.match(settled, /Native shell ran on the build laptop/);
    assert.match(settled, /This chat now runs on this computer/);
    const sent = { id: target.id, grantId: target.grantId, call: { command, workdir, timeoutMs: input.timeout } };
    assert.deepEqual(dispatched, [sent, sent]);
    assert.deepEqual(await pending(), []);
    assert.equal(await service.binding(directory, sessionID), null);
    await access(join(directory, file));
    await assert.rejects(access(join(workdir, file)), { code: "ENOENT" });
  } finally {
    await stop?.(); await bridge.close(); await runtime.close(); await rm(root, { recursive: true, force: true });
  }
});

test("a local chat runs two approved checks in the native CLI, with independent receipts and a policy denial", { timeout: 90_000 }, async t => {
  try { await access(binary); } catch { t.skip("needs: pinned OpenCode V2 binary; set OPENWORK_TEST_OPENCODE2"); return; }
  if (process.platform === "win32") return t.skip("needs: POSIX host for the two local CLI witnesses");
  const root = await realpath(await mkdtemp(join(tmpdir(), "computer-one-shot-")));
  const directory = join(root, "workspace");
  await mkdir(directory);
  const targets = ["Build box", "Test box"].map((label, i) => ({
    id: `rdv_${String(i + 1).repeat(26)}`, label, grantId: randomUUID(), platform: process.platform,
  }));
  for (const target of targets) {
    await mkdir(join(root, target.id));
    await writeFile(join(root, target.id, "marker"), `${target.label} receipt`);
  }
  const seen: string[] = [];
  const config = computersFixture(directory, root);
  const service = createComputerService(config, {
    async status() { return "enabled"; },
    async listComputers() { return { status: "enabled", computers: [] }; },
    async nativeTargets() { return targets; },
    async authorize() { throw new Error("Not a VM"); },
    async runNative(id, grant, input, signal) {
      assert.ok(targets.some(t => id === t.id && t.grantId === grant));
      seen.push(id);
      return runChatCommand({ ...input, id: randomUUID(), expiresAt: Date.now() + input.timeoutMs }, join(root, id), signal);
    },
  }, undefined, { allowNativeShell: async () => true });
  const runtime = createLocalSandboxRuntime(config, { settings: async () => ({ useSandbox: false, forceSandbox: false }) });
  const bridge = await createSandboxToolsBridge(config, runtime, service);
  const jobs = targets.map(t => ({ computer: `native:${t.id}`, command: "cat marker" }));
  const checks = [3, 4].map(n => ({ computer: jobs[1]!.computer, command: `echo "Test ${n} from $(hostname) at $(date '+%H:%M:%S %Z')"` }));
  const plan = [{ routes: true }, { jobs }, ...checks.map(job => ({ jobs: [job] })),
    { jobs: jobs.map(({ computer }) => ({ computer, command: 'echo "$(touch forbidden)"' })) }];
  let stop: (() => Promise<void>) | undefined;
  try {
    const { native, close } = await startEngine(root, directory, bridge, body => {
      const input = plan.shift();
      if (!input) return;
      assert.ok(body.tools?.some(tool => tool.function.name === "runs_on"));
      return { id: `route-${plan.length}`, name: "runs_on", input };
    }, [{ action: "shell", resource: "touch *", effect: "deny", source: "Fixture organization" }]);
    stop = close;
    const session = await native.fetchJson("/api/session", { directory, method: "POST", body: {
      title: "Scoped checks", location: { directory }, model, permissions: [
        { action: "shell", resource: "*", effect: "allow" },
      ],
    } });
    const sessionID = z.object({ data: z.object({ id: z.string() }) }).parse(session.json).data.id;
    const accessRule = nativeAccess(directory, sessionID, jobs[0]!.computer, targets[0]!.grantId);
    assert.ok(accessRule.set({ mode: "full", duration: "15m", version: accessRule.describe().accessVersion }));
    const auto = nativeAccess(directory, sessionID, jobs[1]!.computer, targets[1]!.grantId);
    assert.equal(auto.describe().accessMode, "ask");
    const prompt = await native.fetchJson(`/api/session/${sessionID}/prompt`, { method: "POST", directory, body: { text: "Check both build directories. Keep this chat local." } });
    assert.equal(prompt.status, 200);
    const pending = async () => pendingSchema.parse((await native.fetchJson(`/api/session/${sessionID}/permission`, { directory })).json).data;
    const messages = async () => JSON.stringify((await native.fetchJson(`/api/session/${sessionID}/message`, { directory })).json);
    const waiting = await until(async () => (await pending())[0], async () => `No second-host approval: ${await messages()}`);
    assert.equal(waiting.metadata?.computer, nativeShellLabel(targets[1]!.label));
    assert.deepEqual(waiting.resources, ["cat marker"]);
    const choice = z.object({ version: z.string(), nonce: z.uuid() }).parse(waiting.metadata?.nativeApproval);
    assert.ok(auto.set({ mode: "auto", duration: "chat", version: choice.version, afterApproval: choice.nonce }));
    assert.equal(auto.describe().accessMode, "ask");
    assert.deepEqual(waiting.save, []);
    await until(() => Promise.resolve(seen.length === 1), "First host never started while the second awaited consent");
    assert.deepEqual(seen, [targets[0]!.id]);
    const reply = await native.fetchJson(`/api/session/${sessionID}/permission/${waiting.id}/reply`, { method: "POST", directory, body: { decision: "once" } });
    assert.equal(reply.status, 204);
    const settled = await until(async () => {
      const text = await messages();
      return text.includes('"finish":"stop"') ? text : undefined;
    }, async () => `Jobs did not settle: ${await messages()}`);
    for (const target of targets) {
      assert.ok(settled.includes(`${target.label} receipt`));
      await assert.rejects(access(join(root, target.id, "forbidden")), { code: "ENOENT" });
    }
    for (const n of [3, 4]) assert.match(settled, new RegExp(`Test ${n} from [^ ]+ at [0-9]{2}:[0-9]{2}:[0-9]{2}`));
    assert.deepEqual(seen, [targets[0]!.id, targets[1]!.id, targets[1]!.id, targets[1]!.id]);
    assert.equal(auto.describe().accessMode, "auto");
    assert.equal(settled.match(/blocked for Fixture organization/g)?.length, 2);
    assert.equal(await service.binding(directory, sessionID), null);

    // Identical commands in one tool call must not share a permission decision, even with default rules.
    const fresh = await native.fetchJson("/api/session", { directory, method: "POST", body: {
      title: "Independent permissions", location: { directory }, model,
    } });
    const other = z.object({ data: z.object({ id: z.string() }) }).parse(fresh.json).data.id;
    const api = `/api/session/${other}`;
    plan.push({ jobs });
    const check = await native.fetchJson(`${api}/prompt`, { directory, method: "POST", body: { text: "Check both build directories." } });
    assert.equal(check.status, 200);
    for (const [i, target] of targets.entries()) {
      const request = await until(async () => {
        const list = pendingSchema.parse((await native.fetchJson(`${api}/permission`, { directory })).json).data;
        assert.ok(list.length <= 1);
        return list.find(item => item.metadata?.computer === nativeShellLabel(target.label));
      }, `Missing independent prompt for ${target.label}`);
      assert.equal(seen.length, 4);
      const response = await native.fetchJson(`${api}/permission/${request.id}/reply`, {
        directory, method: "POST", body: { decision: i === 0 ? "reject" : "once" },
      });
      assert.equal(response.status, 204);
    }
    const mixed = await until(async () => {
      const text = JSON.stringify((await native.fetchJson(`${api}/message`, { directory })).json);
      return text.includes('"finish":"stop"') ? text : undefined;
    }, "The approved host never returned its receipt");
    assert.match(mixed, /Test box receipt/);
    assert.doesNotMatch(mixed, /Build box receipt/);
    assert.deepEqual(seen.slice(4), [targets[1]!.id]);
    assert.equal(await service.binding(directory, other), null);
  } finally {
    await stop?.(); await bridge.close(); await runtime.close(); await rm(root, { recursive: true, force: true });
  }
});

test("the engine prompts separately for a native switch and a rename, even under allow rules", { timeout: 90_000 }, async t => {
  try { await access(binary); } catch { t.skip("needs: pinned OpenCode V2 binary; set OPENWORK_TEST_OPENCODE2"); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), "computer-change-")));
  const directory = join(root, "workspace");
  await mkdir(directory);
  const target = { id: `rdv_${"1".repeat(26)}`, label: "Workshop", grantId: randomUUID(), platform: "darwin" };
  const config = computersFixture(directory, root);
  const service = createComputerService(config, {
    async status() { return "enabled"; },
    async listComputers() { return { status: "enabled", computers: [] }; },
    async nativeTargets() { return [target]; },
    async authorize() { throw new Error("Not a VM"); },
    async runNative() { throw new Error("Unexpected execution"); },
    async prepareRename(id, label) {
      assert.equal(id, target.id);
      return { previous: target.label, async apply() { target.label = label; } };
    },
  }, undefined, { allowNativeShell: async () => true });
  const runtime = createLocalSandboxRuntime(config, { settings: async () => ({ useSandbox: false, forceSandbox: false }) });
  const bridge = await createSandboxToolsBridge(config, runtime, service);
  const plan = [{ computer: `native:${target.id}` }, { computer: target.id, renameTo: "Studio" }];
  let stop: (() => Promise<void>) | undefined;
  try {
    const { native, close } = await startEngine(root, directory, bridge, () => {
      const change = plan.shift();
      return change && { id: `change-${plan.length}`, name: "runs_on", input: { change } };
    });
    stop = close;
    const actions = ["switch_computer", "rename_computer"];
    const created = await native.fetchJson("/api/session", { directory, method: "POST", body: {
      title: "Confirm changes", location: { directory }, model, permissions: actions.map(action => ({ action, resource: "*", effect: "allow" })),
    } });
    const sessionID = z.object({ data: z.object({ id: z.string() }) }).parse(created.json).data.id;
    const api = `/api/session/${sessionID}`;
    const prompt = await native.fetchJson(`${api}/prompt`, { directory, method: "POST", body: { text: "Switch to Workshop, then rename it Studio in OpenWork." } });
    assert.equal(prompt.status, 200);
    for (const action of actions) {
      const waiting = await until(async () => pendingSchema.parse((await native.fetchJson(`${api}/permission`, { directory })).json).data.find(item => item.action === action), `Missing ${action} approval`);
      assert.deepEqual(waiting.save, []);
      assert.match(waiting.resources[0] ?? "", /Workshop/);
      assert.equal(target.label, "Workshop");
      assert.equal((await service.binding(directory, sessionID))?.id, action === "switch_computer" ? undefined : `native:${target.id}`);
      const reply = await native.fetchJson(`${api}/permission/${waiting.id}/reply`, { directory, method: "POST", body: { decision: "once" } });
      assert.equal(reply.status, 204);
    }
    await until(async () => (await service.binding(directory, sessionID))?.label === nativeShellLabel("Studio"), "The confirmed name was not applied");
    assert.equal(target.label, "Studio");
  } finally {
    await stop?.(); await bridge.close(); await runtime.close(); await rm(root, { recursive: true, force: true });
  }
});

async function until<T>(read: () => Promise<T>, message: string | (() => Promise<string>)) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  throw new Error(typeof message === "string" ? message : await message());
}

for (const enabled of [false, true]) test(`local checks across chats respect scheduling (enabled=${enabled}) while unrelated commands still run`, { timeout: 100_000 }, async t => {
  try { await access(binary); } catch { t.skip("needs: pinned OpenCode V2 binary"); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), "chat-work-")));
  const directory = join(root, "workspace");
  await mkdir(directory);
  const config = computersFixture(directory, root);
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/org") return Response.json({ features: { localWorkScheduling: enabled } });
    if (path === "/v1/me/desktop-config") return Response.json({ agentPermissions: { rules: [] } });
    return Response.json({});
  } });
  const policy = managedDesktopPolicy(config);
  const runtime = createLocalSandboxRuntime(config, { settings: async () => ({ useSandbox: false, forceSandbox: false }) });
  let engine: Awaited<ReturnType<typeof startEngine>> | undefined;
  const bridge = await createSandboxToolsBridge(config, runtime, undefined, () => engine?.native);
  try {
    await policy.setSession({ baseUrl: `http://127.0.0.1:${den.port}`, orgId: "org_fixture", token: "fixture" });
    assert.equal(await policy.localWorkSchedulingEnabled(), enabled);
    const ids = new Set<string>();
    for (const id of ["one", "two", "three"]) {
      await writeFile(join(directory, id + ".mjs"), `
        import { appendFileSync, existsSync } from "node:fs";
        appendFileSync("timeline", "start ${id}\\n");
        const end = Date.now() + 20000;
        while (!existsSync("release") && Date.now() < end) await new Promise(done => setTimeout(done, 50));
        appendFileSync("timeline", "end ${id}\\n");
      `);
    }
    engine = await startEngine(root, directory, bridge, body => {
      const id = /fixture-command-(one|two|three|light|cancel|waiting)/.exec(JSON.stringify(body.messages))?.[1];
      if (id === "cancel" && ids.has(id) && !ids.has("hold")) {
        ids.add("hold");
        return { id: "call_hold", name: "shell", input: { command: "touch holding && sleep 20" } };
      }
      if (!id || ids.has(id)) return;
      ids.add(id);
      const command = id === "light" ? "touch light" : `node --test ${id}.mjs`;
      return { id: "call_" + id, name: "shell", input: { command, background: id === "one" || id === "cancel" } };
    });
    const native = engine.native;
    const launch = async (id: string) => {
      const created = await native.fetchJson("/api/session", { directory, method: "POST", body: {
        title: "Local checks", location: { directory }, model, permissions: [{ action: "*", resource: "*", effect: "allow" }],
      } });
      const sessionId = z.object({ data: z.object({ id: z.string() }) }).parse(created.json).data.id;
      const prompt = await native.fetchJson(`/api/session/${sessionId}/prompt`, { directory, method: "POST", body: { text: "fixture-command-" + id } });
      assert.equal(prompt.status, 200);
      return sessionId;
    };
    const timeline = () => readFile(join(directory, "timeline"), "utf8").catch(() => "");
    const interrupt = async (sessionId: string) => {
      const stop = await native.fetchJson("/api/session/" + sessionId + "/interrupt", { directory, method: "POST", body: {} });
      assert.deepEqual(stop.json, { interrupted: true });
    };
    await launch("one");
    await until(async () => (await timeline()).includes("start one"), "First check never started");
    await launch("two");
    await launch("three");
    await until(async () => ids.size === 3, "The other two chats did not request their checks");
    await launch("light");
    await until(async () => access(join(directory, "light")).then(() => true, () => false), "Light command was blocked");
    if (enabled) await delay(800);
    else await until(async () => (await timeline()).match(/^start /gm)?.length === 3, "Disabled queue blocked a check");
    const running = await timeline();
    assert.ok(!running.includes("end"), running);
    assert.equal(running.trim().split("\n").length < 3, enabled, running);
    if (enabled) {
      await writeFile(join(directory, "waiting.mjs"), 'import { writeFileSync } from "node:fs"; writeFileSync("unexpected", "");');
      const waiting = await launch("waiting");
      await until(async () => ids.has("waiting"), "The waiting chat did not request its check");
      await delay(200);
      await interrupt(waiting);
    }
    await writeFile(join(directory, "release"), "");
    await until(async () => (await timeline()).match(/^end /gm)?.length === 3, "Queued checks did not drain");
    if (!enabled) return;
    await writeFile(join(directory, "cancel.mjs"), "await new Promise(done => setTimeout(done, 20000));");
    const sessionId = await launch("cancel");
    await until(async () => access(join(directory, "holding")).then(() => true, () => false), "The background check did not return");
    const shells = async () => z.object({ data: z.array(z.object({
      id: z.string(), status: z.string(), metadata: z.object({ sessionID: z.string(), background: z.boolean().optional() }),
    })) }).parse((await native.fetchJson("/api/shell", { directory })).json).data;
    const check = (await shells()).find(shell => shell.metadata.sessionID === sessionId && shell.metadata.background);
    assert.equal(check?.status, "running");
    await interrupt(sessionId);
    await until(async () => !(await shells()).some(item => item.id === check?.id && item.status === "running"),
      "Background check outlived the interrupted turn");
    await assert.rejects(access(join(directory, "unexpected")), { code: "ENOENT" });
  } finally {
    await engine?.close();
    await bridge.close();
    await runtime.close();
    await den.stop();
    await rm(root, { recursive: true, force: true });
  }
});
