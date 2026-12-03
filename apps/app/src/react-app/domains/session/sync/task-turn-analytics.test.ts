import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest } = await import("./session-sync");
const { taskTurns, taskTurnScope, trackTaskTurn, withTaskTurnInterruption } = await import("./task-turn-analytics");
after(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

const model = { providerID: "direct-provider", modelID: "requested-model" };

for (const native of [false, true]) test(`${native ? "v2" : "v1"} confirms submission, captures model and text, and deduplicates terminal events`, async () => {
  const sync = { workspaceId: "workspace-fixture", baseUrl: `http://127.0.0.1:9/w/test/opencode${native ? "2" : ""}`, openworkToken: "test-token" };
  const sessionID = `analytics-session-${native}`;
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [] });
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const apply = (type: string, properties: Record<string, unknown>) => __applySessionSyncEventForTest(sync, { type, properties: { sessionID, ...properties } });
  const events = () => globalThis.__openwork?.events(200) ?? [];
  const pendingAlready = globalThis.__openwork?.events(200).filter(({ name }) => name === "analytics.task_message_accepted").length ?? 0;
  const turn = trackTaskTurn({ baseUrl: sync.baseUrl, sessionId: sessionID, origin: "queue", model, textLength: 3,
    draft: { messageId: "synthetic-id", mode: "prompt", text: "abc", parts: [], attachments: [] } });
  try {
    const pending = Promise.withResolvers<{ error?: unknown }>();
    const sending = turn.send(() => pending.promise);
    assert.equal(events().filter(({ name }) => name === "analytics.task_message_accepted").length, pendingAlready);
    const sent = events().findLast(({ name }) => name === "analytics.task_message_sent")?.data;
    assert.ok(sent && typeof sent === "object" && "turn_id" in sent && typeof sent.turn_id === "string");
    assert.match(sent.turn_id, /^[0-9a-f-]{36}$/);
    assert.partialDeepStrictEqual(sent, { origin: "queue", model_id: "requested-model" });
    pending.resolve({});
    await sending;
    const acceptances = events().filter(({ name }) => name === "analytics.task_message_accepted");
    assert.equal(acceptances.length, pendingAlready + 1);
    assert.partialDeepStrictEqual(acceptances.at(-1)?.data, { turn_id: sent.turn_id, origin: "queue" });
    if (native) apply("session.execution.started", {});
    else apply("session.status", { status: { type: "busy" } });
    apply("message.updated", { info: { sessionID, id: "reply", parentID: "synthetic-id", role: "assistant", providerID: "direct-provider", modelID: "served-model" } });
    apply("message.part.delta", { messageID: "reply", partID: "text", field: "text", delta: "private text" });
    const terminal = native ? "session.execution.succeeded" : "session.idle";
    const beforeCompleted = events().filter(({ name }) => name === "analytics.task_run_completed").length;
    apply(terminal, {});
    apply(terminal, {});
    const outcomes = events().filter(({ name }) => name === "analytics.task_run_completed");
    assert.equal(outcomes.length, beforeCompleted + 1);
    assert.partialDeepStrictEqual(outcomes.at(-1)?.data, { turn_id: sent.turn_id, origin: "queue",
      model_id: "served-model", provider_id: "direct-provider", has_text_output: true });
    assert.doesNotMatch(JSON.stringify(outcomes.at(-1)?.data), /private text/);
  } finally {
    dispose();
    globalThis.fetch = fetch;
  }
});

test("a real session.error during desktop Stop yields stopped rather than errored", async () => {
  const sync = { workspaceId: "workspace-stop", baseUrl: "http://127.0.0.1:9/w/test/opencode2", openworkToken: "test-token" };
  const sessionID = "analytics-stop";
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [] });
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const apply = (type: string, properties: Record<string, unknown>) => __applySessionSyncEventForTest(sync, { type, properties: { sessionID, ...properties } });
  try {
    const turn_id = taskTurns.start(taskTurnScope(sync.baseUrl, sessionID), "stop-prompt", "composer", { providerId: model.providerID, modelId: model.modelID }, {});
    taskTurns.accept(turn_id);
    apply("session.execution.started", {});
    await withTaskTurnInterruption(sync.baseUrl, sessionID, "stopped", async () => {
      apply("session.error", { error: { name: "MessageAbortedError", data: { message: "The message was interrupted" } } });
    });
    const terminals = globalThis.__openwork?.events(200).filter(({ name, data }) => name.startsWith("analytics.task_run_") && data && typeof data === "object" && "turn_id" in data && data.turn_id === turn_id) ?? [];
    assert.deepEqual(terminals.map(({ name }) => name), ["analytics.task_run_stopped"]);
    assert.partialDeepStrictEqual(terminals[0]?.data, { reason: "stopped", responsible: "user_action" });
  } finally {
    dispose();
    globalThis.fetch = fetch;
  }
});
