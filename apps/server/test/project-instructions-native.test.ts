import assert from "node:assert/strict";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { sessionLinkMetadata } from "@openwork/types/session-link";
import { z } from "zod";
import { createManagedOpencodeV2Server } from "../src/managed-opencode-v2.js";
import { createV2ContextBridge } from "../src/opencode-v2-context-bridge.js";
import { projectInstructionsForChat, writeProjectInstructions } from "../src/project-instructions.js";
import { updateSessionGroupState } from "../src/session-groups.js";
import type { ServerConfig } from "../src/types.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";

const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
const modelInput = z.object({
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown().optional() })),
});
const sessionSchema = z.object({ data: z.object({ id: z.string() }) });

test("the pinned native engine gives a project's instructions to its chats, their sub-agents and their side chats", { timeout: 90_000 }, async t => {
  try { await access(binary); } catch { t.skip("needs: OpenCode V2 binary; set OPENWORK_TEST_OPENCODE2"); return; }
  const root = await mkdtemp(join(tmpdir(), "openwork-native-project-"));
  const home = join(root, "home");
  const directory = join(root, "chats");
  await mkdir(home); await mkdir(directory);
  const previousDb = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  const config = { configPath: join(root, "server.json"), workspaces: [{ id: "home", name: "OpenWork Chat", path: directory, preset: "starter", workspaceType: "local" }] } as unknown as ServerConfig;
  const bridge = await createV2ContextBridge(async (path, init) => {
    if (path === "/experimental/project-instructions") {
      const { sessionIds } = z.object({ sessionIds: z.array(z.string()) }).parse(JSON.parse(String(init?.body)));
      return { instructions: await projectInstructionsForChat(config, sessionIds) };
    }
    if (path === "/experimental/connect/skills") return { skills: [] };
    throw new Error(`unexpected host request ${path}`);
  });
  const requests: Array<{ system: string; prompt: string }> = [];
  const model = createServer(async (req, res) => {
    const frame = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "native-project", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    let text = "";
    for await (const chunk of req) text += String(chunk);
    const body = modelInput.parse(JSON.parse(text));
    const content = (role: string) => JSON.stringify(body.messages.filter(message => message.role === role).map(message => message.content));
    if (body.tools?.length) requests.push({ system: content("system"), prompt: content("user") });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delegate = body.tools?.some(tool => tool.function.name === "subagent") && content("user").includes("DELEGATE") && !body.messages.some(message => message.role === "tool");
    res.end((delegate
      ? frame({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "subagent", arguments: JSON.stringify({ agent: "general", description: "Check", prompt: "HELPER check the plan" }) } }] }) + frame({}, "tool_calls")
      : frame({ role: "assistant", content: "Done" }) + frame({}, "stop")) + "data: [DONE]\n\n");
  });
  model.listen(0, "127.0.0.1"); await once(model, "listening");
  const address = model.address(); assert.ok(address && typeof address !== "string");
  let engine: Awaited<ReturnType<typeof createManagedOpencodeV2Server>> | undefined;
  try {
    engine = await createManagedOpencodeV2Server({ bin: binary, rootDir: join(root, "engine"), contextTools: bridge,
      env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_DISABLE_MODELS_FETCH: "true" } });
    const { fetchJson, injectProvider } = engine;
    await injectProvider({ id: "native_fixture", name: "Native fixture", apiKey: "fixture", baseUrl: `http://127.0.0.1:${address.port}/v1`,
      models: [{ id: "fixture", name: "Fixture", config: { limit: { context: 128000, output: 4096 }, tool_call: true } }] });
    const chat = async (metadata?: Record<string, unknown>) => {
      const created = await fetchJson("/api/session", { method: "POST", body: { title: "Project witness", location: { directory }, model: { providerID: "native_fixture", id: "fixture" }, permissions: [{ action: "*", resource: "*", effect: "allow" }], ...(metadata ? { metadata } : {}) } });
      assert.equal(created.status, 200, JSON.stringify(created.json));
      return sessionSchema.parse(created.json).data.id;
    };
    const systemFor = async (sessionId: string, prompt: string, marker = prompt) => {
      const from = requests.length;
      const sent = await fetchJson(`/api/session/${sessionId}/prompt`, { method: "POST", body: { text: prompt } });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      for (let attempt = 0; attempt < 400; attempt++) {
        const found = requests.slice(from).find(request => request.prompt.includes(marker));
        if (found) return found.system;
        await delay(50);
      }
      throw new Error(`no model request for ${marker}: ${JSON.stringify(requests.slice(from).map(request => request.prompt))}`);
    };

    const filed = await chat();
    const unfiled = await chat();
    const side = await chat(sessionLinkMetadata({ kind: "side", parentID: filed, owned: true }));
    await updateSessionGroupState(config, "home", () => ({ groups: [{ id: "launch", label: "Launch" }, { id: "research", label: "Research" }], assignments: { [filed]: "launch" } }));
    await writeProjectInstructions(config, "home", "launch", { content: "LAUNCH RULES", baseUpdatedAt: null });
    await writeProjectInstructions(config, "home", "research", { content: "RESEARCH RULES", baseUpdatedAt: null });

    const first = await systemFor(filed, "FIRST message");
    assert.match(first, /## Project instructions/);
    assert.match(first, /LAUNCH RULES/);
    assert.doesNotMatch(first, /RESEARCH RULES/);
    assert.match(await systemFor(filed, "DELEGATE this", "HELPER check the plan"), /LAUNCH RULES/);
    assert.match(await systemFor(side, "SIDE question"), /LAUNCH RULES/);
    assert.doesNotMatch(await systemFor(unfiled, "UNFILED question"), /Project instructions|RULES/);

    await updateSessionGroupState(config, "home", current => ({ ...current, assignments: { [filed]: "research" } }));
    const moved = await systemFor(filed, "AFTER moving");
    assert.match(moved, /RESEARCH RULES/);
    assert.doesNotMatch(moved, /LAUNCH RULES/);
  } finally {
    await engine?.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); await bridge.close();
    await closeWorkspaceKvStoreForTests(config);
    if (previousDb === undefined) delete process.env.OPENWORK_RUNTIME_DB; else process.env.OPENWORK_RUNTIME_DB = previousDb;
    await rm(root, { recursive: true, force: true });
  }
});
