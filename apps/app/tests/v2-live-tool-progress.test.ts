import { afterAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createClientV2, createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter";
import { getCapabilityCallSentence } from "../src/lib/capability-call";
import { parseDynamicToolUIPart } from "../src/react-app/domains/session/sync/parse-tool-parts";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("a fresh client restores observed steps only for its own running invocation", async () => {
  const workspace = "http://localhost/w/one/opencode2";
  const sessionID = "ses_reload";
  const messageID = "msg_reload";
  const callID = "call_reload";
  const state = createV2EventTranslationState();
  state.taskSessions.scope = workspace;
  const location = { directory: "/repo" };
  const send = (type: string, extra: Record<string, unknown> = {}) =>
    translateV2Event({ type, location, data: { sessionID, assistantMessageID: messageID, callID, name: "execute", ...extra } }, state);
  const calls = [{ tool: "service.read", status: "running" }];
  send("session.tool.input.started");
  send("session.tool.progress", { metadata: { openworkToolDetails: [{ ...calls[0], input: { query: "private input fixture" } }] } });
  const originalFetch = globalThis.fetch;
  async function read(base: string, status = "running", metadata: Record<string, unknown> = {}) {
    globalThis.fetch = (async () => Response.json({ data: { id: messageID, sessionID, role: "assistant", content: [
      { type: "tool", tool: "execute", callID, state: { status, input: {}, metadata } },
    ] } })) as typeof fetch;
    const result = await createClientV2(base, undefined, {}).session.message({ sessionID, messageID });
    return result.data?.parts.find(part => part.type === "tool")?.state;
  }
  try {
    expect(await read(workspace)).toMatchObject({ metadata: { toolCalls: calls } });
    expect(sessionStorage.getItem("openwork.v2.live-steps.v1")).not.toContain("private input fixture");
    expect(await read("http://localhost/w/two/opencode2")).not.toMatchObject({ metadata: { toolCalls: calls } });
    expect(await read(workspace, "running", { toolCalls: [] })).toMatchObject({ metadata: { toolCalls: [] } });
    expect(await read(workspace)).not.toMatchObject({ metadata: { toolCalls: calls } });
    send("session.tool.progress", { metadata: { toolCalls: calls } });
    expect(await read(workspace)).toMatchObject({ metadata: { toolCalls: calls } });
    await read(workspace, "completed");
    expect(await read(workspace)).not.toMatchObject({ metadata: { toolCalls: calls } });
    send("session.tool.progress", { metadata: { toolCalls: calls } });
    expect(await read(workspace)).toMatchObject({ metadata: { toolCalls: calls } });
    send("session.tool.failed", { error: "cancelled" });
    expect(await read(workspace)).not.toMatchObject({ metadata: { toolCalls: calls } });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a reopened native transcript keeps Cloud connector outcomes readable in normal tool rows", async () => {
  const sessionID = "ses_connector";
  const messageID = "msg_connector";
  const input = { name: "mcp:emc_fixture:create_issue", arguments: { title: "Local fixture" } };
  const states = [
    { status: "completed", input, content: [{ type: "text", text: "Local issue created once" }] },
    { status: "error", input, error: { message: "The user rejected this tool call. Do not retry it or use another computer." } },
    { status: "error", input, error: { message: "Your organization blocked this connector action. The action was not run. Do not retry." } },
    { status: "error", input, error: { message: "Could not confirm whether the connected account changed. Check the account before doing anything else. Do not retry this action." } },
  ];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: { id: messageID, sessionID,
    role: "assistant", content: states.map((state, index) => ({ type: "tool", tool: "cloud_connector_act", callID: `call_${index}`, state })),
  } }));
  try {
    const result = await createClientV2("http://localhost/cloud/opencode2", undefined, {}).session.message({ sessionID, messageID });
    const rows = result.data?.parts.flatMap(part => {
      if (part.type !== "tool") return [];
      const row = parseDynamicToolUIPart(part);
      if (!row) return [];
      const sentence = getCapabilityCallSentence(row);
      if (row.state === "output-available") expect(row.output).toBe("Local issue created once");
      return [row.state === "output-error" ? sentence.failure : sentence.past];
    });
    expect(rows).toEqual(["Created issue", "Connector action denied — no changes made", "Connector action blocked by your organization",
      "Connector outcome unknown — check the account before trying again"]);
  } finally {
    fetch.mockRestore();
  }
});
