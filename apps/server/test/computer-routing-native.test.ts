import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { z } from "zod";
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { serve } from "../src/serve-node.js";
import { computerBridgeFixture, computersFixture } from "./fixtures/computers.js";
import { createComputerService } from "../src/computers/service.js";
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

async function startEngine(root: string, directory: string, bridge: { url: string; token: string }, nextTool: (body: z.infer<typeof requestSchema>) => ModelToolCall | undefined) {
  const plugins = join(root, "plugins");
  const home = join(root, "home");
  await mkdir(plugins);
  await mkdir(home);
  const previousPluginDir = process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR;
  for (const name of ["openwork-context-v2", "openwork-mcp-results-v2", "openwork-mcp-readiness-v2", "openwork-visible-reasoning-v2", "openwork-auto-route-v2", "openwork-sandbox-v2", "openwork-private-values-v2"]) {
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
      bin: binary, rootDir: join(root, "engine"), contextTools: { ...bridge, sandbox: bridge },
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
      assert.deepEqual(waiting.resources, [command, `Working directory: ${JSON.stringify(workdir)}`]);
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

async function until<T>(read: () => Promise<T>, message: string | (() => Promise<string>)) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  throw new Error(typeof message === "string" ? message : await message());
}
