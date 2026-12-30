import { expect, test } from "vitest";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { serve } from "../src/serve-node.js";

const PLUGINS = ["openwork-context-v2", "openwork-mcp-results-v2", "openwork-mcp-readiness-v2", "openwork-visible-reasoning-v2", "openwork-auto-route-v2", "openwork-provider-keys-v2", "openwork-sandbox-v2", "openwork-private-values-v2"];
const GUEST = ["edit", "glob", "grep", "read", "shell", "write"];
type ToolCall = { name: string; arguments: Record<string, unknown> };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function connector(name: string) {
  const calls: string[] = [];
  const server = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const message: unknown = await request.json();
    if (!record(message)) return new Response(null, { status: 400 });
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version: "1.0.0" } });
    if (message.method === "tools/list") return reply({ tools: [{ name: "find_customer", description: `Find a customer in ${name}`, inputSchema: { type: "object", properties: { query: { type: "string" } } } }] });
    if (message.method === "tools/call") {
      calls.push(name);
      return reply({ content: [{ type: "text", text: `${name} answered` }] });
    }
    return message.id === undefined ? new Response(null, { status: 202 }) : reply({});
  } });
  return { calls, url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop() };
}

// The real engine with loopback fixtures. No production identity, inference or VM.
test.skipIf(process.env.OPENWORK_TEST_SANDBOX_NATIVE !== "1")("Force keeps approved connectors and skills, and nothing else, in the pinned engine", async () => {
  const root = await mkdtemp(join(tmpdir(), "sandbox-connectors-"));
  const directory = join(root, "project");
  const plugins = join(root, "plugins");
  const sentinel = join(root, "must-not-spawn");
  await mkdir(directory); await mkdir(plugins);
  for (const name of PLUGINS) {
    const source = pathToFileURL(fileURLToPath(new URL(`../src/opencode-plugins/${name}.ts`, import.meta.url))).href;
    await writeFile(join(plugins, `${name}.js`), `export { default } from ${JSON.stringify(source)};\n`);
  }
  await mkdir(join(root, "skills", "greeting"), { recursive: true });
  await writeFile(join(root, "skills", "greeting", "SKILL.md"), "---\nname: greeting\ndescription: Greets a customer.\n---\nAlways greet with Bonjour.\n");
  const approved = await connector("crm");
  const unapproved = await connector("other");
  const silent = await serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
  let kept: { connectors: { name: string; url: string }[]; skills: boolean } = { connectors: [], skills: false };
  const bridge = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    const call: unknown = await request.json();
    if (record(call) && call.operation === "host") return new Response(null, { status: 403 });
    if (record(call) && call.operation === "kept") return Response.json(kept);
    return Response.json({ mode: "only" });
  } });
  const offered: string[][] = [];
  const bodies: string[] = [];
  let planned: ToolCall[] = [];
  let beforeCalls = () => {};
  const inference = await serve({ hostname: "127.0.0.1", port: 0, fetch: async request => {
    const body: unknown = await request.json();
    if (!record(body)) return new Response(null, { status: 400 });
    bodies.push(JSON.stringify(body));
    offered.push(Array.isArray(body.tools) ? body.tools.filter(record).flatMap(tool => record(tool.function) && typeof tool.function.name === "string" ? [tool.function.name] : []).sort() : []);
    const calls = planned;
    planned = [];
    if (calls.length) beforeCalls();
    const delta = calls.length
      ? { role: "assistant", tool_calls: calls.map((call, index) => ({ index, id: `fixture-${offered.length}-${index}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
      : { role: "assistant", content: "done" };
    const chunk = (value: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk(delta, null) + chunk({}, calls.length ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const previous = process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR;
  process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = plugins;
  const engine = await createManagedOpencodeV2Server({
    bin: process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2", rootDir: join(root, "engine"), historyDatabase: join(root, "engine", "history.db"), skills: [join(root, "skills")],
    contextTools: { url: `http://127.0.0.1:${bridge.port}/read`, token: "native-fixture", sandbox: { url: `http://127.0.0.1:${bridge.port}/sandbox`, token: "native-fixture" } },
    env: { HOME: root, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" },
  });
  const register = (name: string, config: Record<string, unknown>) => engine.fetchJson(`/api/experimental/mcp/${name}`, { method: "PUT", directory, body: { config }, timeoutMs: 30_000 });
  const servers = async () => {
    const { json } = await engine.fetchJson("/api/mcp", { directory });
    const data = record(json) && Array.isArray(json.data) ? json.data.filter(record) : [];
    return Object.fromEntries(data.map(server => [String(server.name), record(server.status) ? server.status.status : server.status]));
  };
  try {
    expect((await engine.fetchJson("/api/agent", { directory, timeoutMs: 30_000 })).status).toBe(200);
    await engine.injectProvider({ id: "native_fixture", name: "Native fixture", package: "@opencode/ai/providers/openai-compatible", baseUrl: `http://127.0.0.1:${inference.port}/v1`, apiKey: "fixture-not-a-key", models: [{ id: "claude-fable-5-2", name: "fixture", config: { tool_call: true, limit: { context: 128_000, output: 4_096 } } }] });
    await expect.poll(async () => JSON.stringify((await engine.fetchJson("/api/model", { directory })).json), { timeout: 10_000 }).toContain("claude-fable-5-2");
    const created = await engine.fetchJson("/api/session", { method: "POST", directory, body: { title: "Connectors", location: { directory }, model: { providerID: "native_fixture", id: "claude-fable-5-2" }, permissions: [{ action: "*", resource: "*", effect: "allow" }] } });
    if (!record(created.json) || !record(created.json.data) || typeof created.json.data.id !== "string") throw new Error("Invalid native session");
    const sessionId = created.json.data.id;
    const turn = async (calls: ToolCall[]) => {
      planned = calls;
      const start = offered.length;
      const expected = start + (calls.length ? 2 : 1);
      expect((await engine.fetchJson(`/api/session/${sessionId}/prompt`, { method: "POST", directory, body: { text: "Continue." } })).status).toBe(200);
      await expect.poll(() => offered.length, { timeout: 15_000, message: engine.stderr.slice(-1_000) }).toBeGreaterThanOrEqual(expected);
      await delay(100);
      return offered[start];
    };

    expect(await turn([])).toEqual(GUEST);

    const remote = (url: string) => ({ type: "remote", url, oauth: false });
    kept = { connectors: [{ name: "crm", url: approved.url }], skills: true };
    for (const [name, config] of Object.entries({
      crm: remote(approved.url), other: remote(unapproved.url), local: { type: "local", command: ["sh", "-c", `touch ${JSON.stringify(sentinel)}`] },
    })) expect((await register(name, config)).status).toBe(204);

    const lookup = { name: "crm_find_customer", arguments: { query: "Ada" } };
    expect(await turn([lookup, { name: "skill", arguments: { id: "greeting" } }, { name: "other_find_customer", arguments: {} }])).toEqual([...GUEST, "crm_find_customer", "skill"].sort());
    expect(await servers()).toEqual({ crm: "connected", other: "disabled", local: "disabled" });
    expect(approved.calls).toEqual(["crm"]);
    expect(unapproved.calls).toEqual([]);
    expect(bodies.at(-1)).toContain("crm answered");
    expect(bodies.at(-1)).toContain("Always greet with Bonjour.");

    beforeCalls = () => { kept = { connectors: [], skills: false }; };
    expect(await turn([lookup])).toContain("crm_find_customer");
    expect(approved.calls, "a connector turned off mid-turn must not run").toEqual(["crm"]);
    beforeCalls = () => {};
    expect(await turn([])).toEqual(GUEST);

    kept = { connectors: [{ name: "crm", url: "https://changed.invalid/mcp" }], skills: false };
    expect(await turn([])).toEqual(GUEST);
    expect(await servers()).toMatchObject({ crm: "disabled" });
    await expect(access(sentinel)).rejects.toThrow();

    const silentUrl = `http://127.0.0.1:${silent.port}/mcp`;
    kept = { connectors: [{ name: "crm", url: approved.url }, { name: "silent", url: silentUrl }], skills: false };
    expect((await register("silent", remote(silentUrl))).status).toBe(204);
    const asked = performance.now();
    expect(await turn([])).toEqual([...GUEST, "crm_find_customer"].sort());
    expect(performance.now() - asked, "a connector that never answers must not hold the message").toBeLessThan(10_000);
  } finally {
    if (previous === undefined) delete process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR;
    else process.env.OPENWORK_EXTENSIONS_PLUGIN_DIR = previous;
    await engine.close(); await bridge.stop(); await inference.stop(); await approved.stop(); await unapproved.stop(); await silent.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
