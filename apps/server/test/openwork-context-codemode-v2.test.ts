import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import nativeContext from "../src/opencode-plugins/openwork-context-v2.js";
import { createV2ContextBridge } from "../src/opencode-v2-context-bridge.js";
import { groupHost, listedAssignments } from "./fixtures/native-codemode-groups.js";

type NativeTool = {
  name: string;
  input: Record<string, unknown>;
  options: { codemode: boolean };
  execute(input: unknown, call: { signal: AbortSignal; sessionID: string; agent: string; messageID: string; id: string }): Promise<unknown>;
};
const resultSchema = z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })) });
const envelopeSchema = z.object({ ok: z.boolean(), result: z.unknown().optional() }).passthrough();
const contextSchema = z.object({ context: z.object({ availableAffordances: z.array(z.object({ id: z.string() })) }) });

async function register(options: Parameters<typeof nativeContext.setup>[0]["options"]) {
  const tools = new Map<string, NativeTool>();
  const stop = await nativeContext.setup({ options,
    tool: { async hook() { return { async dispose() {} }; }, async transform(callback) {
      callback({ add: tool => tools.set(tool.name, tool) });
      return { async dispose() { tools.clear(); } };
    } },
    skill: { async transform() { return { async dispose() {} }; }, async reload() {} },
  });
  return { tools, stop };
}

async function invoke(tool: NativeTool | undefined, input: unknown) {
  assert.ok(tool);
  const result = await tool.execute(input, { signal: new AbortController().signal, sessionID: "ses_caller", agent: "build", messageID: "msg_test", id: "call_test" });
  const text = resultSchema.parse(result).content[0]?.text;
  assert.ok(text);
  return JSON.parse(text);
}

async function post(endpoint: { url: string; token: string }, body: unknown) {
  return fetch(endpoint.url, { method: "POST", headers: { Authorization: `Bearer ${endpoint.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("context topics return the requested guide and keep the full no-argument lookup compatible", async () => {
  const state = groupHost();
  const bridge = await createV2ContextBridge(state.request);
  const native = await register(bridge);
  try {
    const tool = native.tools.get("openwork_context");
    const properties = z.object({ properties: z.object({ topic: z.object({ enum: z.array(z.string()) }) }) }).parse(tool?.input).properties;
    assert.deepEqual(properties.topic.enum, ["app", "automations", "connections"]);
    const full = await invoke(tool, {});
    const app = await invoke(tool, { topic: "app" });
    assert.deepEqual(Object.keys(app.instructions), ["context"]);
    assert.equal(app.instructions.context, full.instructions.context);
    assert.deepEqual(app.context.availableAffordances, full.context.availableAffordances);
    assert.ok(full.context.contributions.some((provider: { affordances: unknown[] }) => provider.affordances.length > 0));
    for (const provider of app.context.contributions) assert.equal(provider.affordances, undefined);
    const automation = await invoke(tool, { topic: "automations" });
    assert.deepEqual(automation.instructions, { automations: full.instructions.automations });
    assert.deepEqual(automation.context.availableAffordances, full.context.availableAffordances.filter((action: { id: string }) => action.id === "automation.propose"));
    assert.equal(automation.context.revision, full.context.revision);
    assert.match(automation.instructions.automations, /only when the person asks/);
    const connections = await invoke(tool, { topic: "connections" });
    assert.deepEqual(connections, { ok: true, instructions: { connectionQuestions: full.instructions.connectionQuestions } });
    await assert.rejects(invoke(tool, { topic: "unknown" }), /400/);
    assert.deepEqual(state.writes, []);
  } finally { await native.stop(); await bridge.close(); }
});

test("a connection guide uses the host's sign-in UI without loading skill or action catalogs", async () => {
  const reads: string[] = [];
  const bridge = await createV2ContextBridge(async path => {
    reads.push(path);
    return { ok: true, context: { features: { connectionQuestions: true } } };
  });
  try {
    const response = await post(bridge, { name: "openwork_context", input: { topic: "connections" } });
    assert.equal(response.status, 200);
    const body = z.object({ instructions: z.object({ connectionQuestions: z.string() }) }).parse(await response.json());
    assert.match(body.instructions.connectionQuestions, /verified, unambiguous connection identity/);
    assert.match(body.instructions.connectionQuestions, /On Skip, continue without that connection/);
    assert.deepEqual(reads, ["/experimental/ui-control/request"]);
  } finally { await bridge.close(); }
});

test("native affordances are available directly and through Code Mode", async () => {
  const state = groupHost();
  const bridge = await createV2ContextBridge(state.request);
  const native = await register(bridge);
  try {
    for (const name of ["openwork_context", "openwork_query", "openwork_execute"]) assert.equal(native.tools.get(name)?.options.codemode, true);
    const context = contextSchema.parse(await invoke(native.tools.get("openwork_context"), {}));
    assert.ok(context.context.availableAffordances.some(entry => entry.id === "session.group.move"));
    const moved = envelopeSchema.parse(await invoke(native.tools.get("openwork_execute"), { id: "session.group.move", args: { workspaceId: "ws1", sessionId: "move-a", groupId: "done" } }));
    assert.equal(moved.ok, true, "direct commands remain available");
    assert.equal(state.writes.length, 1);
  } finally { await native.stop(); await bridge.close(); }
});

test("native module commands are discovered and sent to the renderer without opening other command ids", async () => {
  const id = "module.writing-desk.insert-outline.composer._r_1_";
  const unregistered = "module.writing-desk.missing.composer._r_1_";
  const malformed = "module.writing-desk.insert-outline.extra";
  const executor = { kind: "openwork" };
  const moduleAction = { id, kind: "command", executor, confirmation: "always", availability: { enabled: true } };
  const received: unknown[] = [];
  let confirmed = false;
  const bridge = await createV2ContextBridge(async (path, init) => {
    if (path === "/experimental/connect/skills") return { skills: [] };
    assert.equal(path, "/experimental/ui-control/request");
    const body = JSON.parse(String(init?.body));
    if (body.kind === "context") return { ok: true, context: { revision: 9, availableAffordances: [
      moduleAction, { id: malformed, kind: "command", executor }, { id: "composer.set_text", kind: "command", executor },
      { id: "module.other.run", kind: "command", executor: { kind: "tool", tool: "remote" } },
    ] } };
    assert.equal(body.kind, "command");
    received.push(body.input);
    if (body.input.id !== id) return { ok: false, id: body.input.id, code: "unavailable", error: "Unknown command" };
    if (!confirmed) return { ok: false, id, code: "failed", error: "User cancelled action." };
    return { ok: true, id, result: body.input.args.text, effects: { data: "write", ui: "none", external: false } };
  });
  const native = await register(bridge);
  try {
    const context = await invoke(native.tools.get("openwork_context"), { topic: "app" });
    const moduleCommands = context.context.availableAffordances.filter((entry: { id: string }) => entry.id.startsWith("module."));
    assert.deepEqual(moduleCommands, [moduleAction]);
    const execute = native.tools.get("openwork_execute");
    const args = { text: "Outline" };
    assert.equal((await invoke(execute, { id, args })).error, "User cancelled action.");
    confirmed = true;
    assert.equal((await invoke(execute, { id, args })).result, args.text);
    assert.equal((await invoke(execute, { id: unregistered })).code, "unavailable");
    for (const rejected of [malformed, "composer.set_text"]) {
      await assert.rejects(invoke(execute, { id: rejected }), /not available here/);
    }
    assert.deepEqual(received, [
      { id, args, origin: { sessionId: "ses_caller" } },
      { id, args, origin: { sessionId: "ses_caller" } },
      { id: unregistered, origin: { sessionId: "ses_caller" } },
    ]);
  } finally { await native.stop(); await bridge.close(); }
});

test("Code Mode queries and commands preserve exceptions, host validation, confirmation and receipts", async () => {
  const state = groupHost();
  const bridge = await createV2ContextBridge(state.request);
  const native = await register(bridge);
  try {
    for (const name of ["openwork_context", "openwork_query", "openwork_execute"]) assert.equal(native.tools.get(name)?.options.codemode, true);
    for (const name of ["openwork_drive_upload", "openwork_gmail_draft", "openwork_outlook_draft", "openwork_slack_upload"]) assert.equal(native.tools.get(name)?.options.codemode, false);
    for (const tool of native.tools.values()) if (tool.name.startsWith("browser_") || tool.name.startsWith("computer_") || tool.name.startsWith("drive_")) assert.equal(tool.options.codemode, false);
    const query = native.tools.get("openwork_query");
    const execute = native.tools.get("openwork_execute");
    const before = listedAssignments(await invoke(query, { id: "session.group.list", args: { workspaceId: "ws1" } }));
    for (const [sessionId, groupId] of Object.entries(before)) {
      if (sessionId === "keep" || groupId !== "working") continue;
      const moved = envelopeSchema.parse(await invoke(execute, { id: "session.group.move", args: { workspaceId: "ws1", sessionId, groupId: "done" } }));
      assert.equal(moved.ok, true);
    }
    const after = listedAssignments(await invoke(query, { id: "session.group.list", args: { workspaceId: "ws1" } }));
    assert.deepEqual(after, { keep: "working", "move-a": "done", "move-b": "done" });
    const unknown = envelopeSchema.parse(await invoke(execute, { id: "session.group.move", args: { workspaceId: "ws1", sessionId: "keep", groupId: "unknown" } }));
    assert.equal(unknown.ok, false);
    const unconfirmed = envelopeSchema.parse(await invoke(execute, { id: "session.group.remove", args: { workspaceId: "ws1", groupId: "done" } }));
    assert.equal(unconfirmed.ok, false);
    assert.equal(state.writes.length, 2);
  } finally { await native.stop(); await bridge.close(); }
});

test("Slack upload exposes a strict native schema for local files and one destination", async () => {
  const native = await register({ url: "http://127.0.0.1:1/", token: "test" });
  try {
    const tool = native.tools.get("openwork_slack_upload");
    assert.ok(tool);
    assert.deepEqual(tool.input, {
      type: "object",
      properties: {
        channelId: { type: "string", pattern: "^[CGD][A-Z0-9]{8,}$" },
        threadTs: { type: "string", pattern: "^\\d{1,12}\\.\\d{1,8}$" },
        initialComment: { type: "string", maxLength: 4000 },
        connectionId: { type: "string", pattern: "^emc_[A-Za-z0-9]+$" },
        paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10 },
      },
      required: ["channelId", "paths"],
      additionalProperties: false,
    });
  } finally { await native.stop(); }
});

test("with several workspaces, groups are listed for the calling chat's workspace and a refusal says why", async () => {
  const state = groupHost();
  const seen: string[] = [];
  // A second workspace beside the fixture's; the calling chat lives in ws1.
  const bridge = await createV2ContextBridge(async (path, init) => {
    seen.push(path);
    if (path === "/workspaces") return { items: [{ id: "other", name: "Other" }, { id: "ws1", name: "Workspace" }] };
    if (path === "/workspace/ws1/opencode2/api/session/ses_caller") return { data: { id: "ses_caller", title: "Caller" } };
    if (path.startsWith("/workspace/other/")) throw new Error("not in this workspace");
    return state.request(path, init);
  });
  const native = await register(bridge);
  try {
    const listed = z.object({ ok: z.literal(true), result: z.object({ workspace: z.string() }) }).parse(await invoke(native.tools.get("openwork_query"), { id: "session.group.list" }));
    assert.equal(listed.result.workspace, "Workspace", `listed without naming a workspace (${seen.join(", ")})`);
    await assert.rejects(invoke(native.tools.get("openwork_execute"), { id: "session.group.list" }), /OpenWork command failed \(400\): session\.group\.list only reads\. Call it with openwork_query\./);
    assert.equal(state.writes.length, 0);
  } finally { await native.stop(); await bridge.close(); }
});

test("browser credentials cannot run groups; host validation still guards Code Mode writes", async () => {
  const state = groupHost();
  const bridge = await createV2ContextBridge(state.request);
  const native = await register(bridge);
  try {
    const input = { id: "session.group.move", args: { workspaceId: "ws1", sessionId: "move-a", groupId: "done" } };
    const command = { name: "openwork_execute", sessionId: "ses_caller", input };
    assert.equal((await post({ ...bridge, token: bridge.browser.token }, command)).status, 401);
    assert.equal((await post(bridge, { ...command, input: { id: "extension.call" } })).status, 400);
    const moved = envelopeSchema.parse(await invoke(native.tools.get("openwork_execute"), input));
    assert.equal(moved.ok, true);
    assert.equal(state.writes.length, 1);
  } finally { await native.stop(); await bridge.close(); }
});
