import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { UIMessage } from "ai";
import type { ComposerDraft } from "@/app/types";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { getReactQueryClient } = await import("../../../infra/query-client");
const { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest, trackWorkspaceSessionSync, transcriptKey } = await import("./session-sync");
const { startSendPreparation, taskTurns, taskTurnScope, trackTaskTurn, withTaskTurnInterruption } = await import("./task-turn-analytics");
const { createClient, PromptAdmissionUnknownError } = await import("@/app/lib/opencode");
const { createClientV2 } = await import("@/app/lib/opencode-v2-adapter");
after(async () => { if (ownedDom) await GlobalRegistrator.unregister(); });

const model = { providerID: "direct-provider", modelID: "requested-model" };

for (const [origin, step] of [["edit_resend", "edit_revert"], ["steer", "history"], ["queue", "session"]] as const) {
  test(`${origin} preparation timeout records only the failed step and never implies dispatch`, () => {
    const preparation = startSendPreparation();
    preparation.step = step;
    const turn = trackTaskTurn({ baseUrl: "http://127.0.0.1:9", sessionId: origin, origin, textLength: 14,
      preparation, workspaceType: "local",
      draft: { mode: "prompt", messageId: `${origin}-message`, text: "private prompt", parts: [], attachments: [] } });
    const error = Object.assign(new Error("private history"), { name: "TimeoutError" });
    turn.reject(error);
    turn.reject(error);
    const failures = globalThis.__openwork?.events(200).filter(({ name, data }) => name === "analytics.task_send_failed"
      && data && typeof data === "object" && "turn_id" in data && data.turn_id === turn.turnId) ?? [];
    assert.equal(failures.length, 1);
    assert.partialDeepStrictEqual(failures[0]?.data, {
      failure_stage: "preparation", preparation_step: step, workspace_type: "local", time_to_dispatch_ms: null, time_to_acceptance_ms: null,
    });
    assert.doesNotMatch(JSON.stringify(failures[0]?.data), /private/);
  });
}

test("a bodyless rejection remains a rejection and captures only the HTTP status", async () => {
  const baseUrl = "http://127.0.0.1:9";
  const sessionId = "bodyless-rejection";
  const messageId = "bodyless-message";
  const client = createClient(baseUrl);
  const originalFetch = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async () => {
    posts += 1;
    return new Response(null, { status: 422, headers: { "X-Private": "private-header" } });
  };
  try {
    const turn = trackTaskTurn({ baseUrl, sessionId, origin: "composer", textLength: 14, model,
      draft: { mode: "prompt", messageId, text: "private prompt", parts: [], attachments: [] } });
    const result = await turn.send(() => client.session.promptAsync({ sessionID: sessionId, messageID: messageId, parts: [] }));
    assert.ok(result.error);
    turn.reject(new Error("private error"));
    assert.equal(posts, 1);
    const failure = globalThis.__openwork?.events(200).findLast(({ name }) => name === "analytics.task_send_failed");
    assert.partialDeepStrictEqual(failure?.data, { failure_stage: "explicit_rejection", reason_source: "submission_response", http_status: 422 });
    assert.doesNotMatch(JSON.stringify(failure?.data), /private/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uncertain acceptance is observed without reissuing the prompt", async () => {
  const baseUrl = "http://127.0.0.1:9/opencode2";
  const sessionId = "uncertain-acceptance";
  const messageId = "uncertain-message";
  const turn = trackTaskTurn({ baseUrl, sessionId, origin: "composer", textLength: 0,
    draft: { mode: "prompt", messageId, text: "", parts: [], attachments: [] } });
  const originalFetch = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.endsWith("/prompt")) return Response.json({ data: [] });
    posts += 1;
    return new Response(null, { status: 504 });
  };
  try {
    const client = createClientV2(baseUrl, undefined, {});
    await assert.rejects(turn.send(() => client.session.promptAsync({ sessionID: sessionId, messageID: messageId, parts: [], model })), error => {
      assert.ok(error instanceof PromptAdmissionUnknownError && error.timedOut);
      turn.reject(error);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  const scope = taskTurnScope(baseUrl, sessionId);
  taskTurns.user(scope, messageId);
  taskTurns.notAdmitted(scope, messageId);
  assert.equal(posts, 1);
  const events = globalThis.__openwork?.events(200) ?? [];
  const sent = events.findLast(({ name }) => name === "analytics.task_message_sent")?.data;
  assert.ok(sent && typeof sent === "object" && "turn_id" in sent);
  assert.deepEqual(events.filter(({ data }) => data && typeof data === "object" && "turn_id" in data && data.turn_id === sent.turn_id)
    .map(({ name }) => name), ["analytics.task_message_sent", "analytics.onboarding_composer_submitted", "analytics.task_message_accepted"]);
  taskTurns.complete(scope, messageId);
});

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
    const retryCount = () => events().filter(({ name }) => name === "analytics.task_turn_retry").length;
    const beforeRetry = retryCount();
    const retry = { status: { type: "retry", attempt: 1, message: "private provider text", next: Date.now() + 1_000 } };
    apply("session.status", retry);
    apply("session.status", retry);
    assert.equal(retryCount(), beforeRetry + 1);
    const observed = events().findLast(({ name }) => name === "analytics.task_turn_retry");
    assert.partialDeepStrictEqual(observed?.data, { turn_id: sent.turn_id, retry_kind: "automatic" });
    assert.doesNotMatch(JSON.stringify(observed?.data), /private provider text|synthetic-id|analytics-session/);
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

test("inbox upload failures retain only the attachment stage and safe status", async () => {
  const { draftToParts } = await import("./draft-parts");
  const { OpenworkServerError } = await import("@/app/lib/openwork-server");
  const file = new File(["private bytes"], "private.txt", { type: "text/plain" });
  const draft: ComposerDraft = { mode: "prompt", messageId: "upload-message", text: "private question", parts: [], attachments: [
    { id: "file", file, name: file.name, size: file.size, kind: "file", mimeType: file.type },
  ] };
  const sessionId = "inbox-upload";
  const turn = trackTaskTurn({ baseUrl: "http://127.0.0.1:9", sessionId, origin: "composer", draft, workspaceType: "private path", textLength: draft.text.length });
  const client = { uploadInbox: async () => { throw new OpenworkServerError(507, "insufficient_storage", "private path"); } };
  await assert.rejects(draftToParts(draft, "C:/workspace", sessionId, { workspaceId: "ws", client }), (error) => {
    turn.reject(error);
    return true;
  });
  const failure = globalThis.__openwork?.events(200).findLast(({ name }) => name === "analytics.task_send_failed");
  assert.partialDeepStrictEqual(failure?.data, { failure_stage: "preparation", preparation_step: "attachment_upload", workspace_type: "unknown", reason: "attachment_upload_failed", http_status: 507 });
  assert.doesNotMatch(JSON.stringify(failure?.data), /private/);
});

test("a slow first part reaches the desktop transcript after the assistant message", async () => {
  const sync = { workspaceId: "timing", baseUrl: "http://127.0.0.1:9/opencode2", openworkToken: "test-token" };
  const sessionID = "slow-turn";
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const untrack = trackWorkspaceSessionSync(sync, sessionID);
  const key = transcriptKey(sync.workspaceId, sessionID);
  const query = getReactQueryClient();
  const apply = (type: string, properties: Record<string, unknown>) =>
    __applySessionSyncEventForTest(sync, { type, properties: { sessionID, ...properties } });
  const now = Date.now;
  const fetch = globalThis.fetch;
  let clock = now();
  Date.now = () => clock;
  globalThis.fetch = async () => Response.json({ data: [] });
  try {
    const turn = trackTaskTurn({ baseUrl: sync.baseUrl, sessionId: sessionID, origin: "composer", model, textLength: 3,
      draft: { messageId: "question", mode: "prompt", text: "abc", parts: [], attachments: [] } });
    clock += 20;
    await turn.send(async () => { clock += 80; });
    apply("session.execution.started", {});
    clock += 150;
    apply("message.updated", { info: { sessionID, id: "answer", parentID: "question", role: "assistant" } });
    clock += 10000;
    apply("message.part.updated", { part: { sessionID, id: "part", messageID: "answer", type: "text", text: "private reply" } });
    const transcript = query.getQueryData<UIMessage[]>(key);
    assert.ok(transcript);
    assert.equal(transcript.length, 1);
    assert.equal(transcript[0].id, "answer");
    assert.equal(transcript[0].role, "assistant");
    assert.equal(transcript[0].parts.length, 1);
    assert.partialDeepStrictEqual(transcript[0].parts[0], { type: "text", text: "private reply" });
    apply("session.execution.succeeded", {});
    const result = globalThis.__openwork?.events(200).findLast(({ name }) => name === "analytics.task_run_completed");
    assert.partialDeepStrictEqual(result?.data, {
      time_to_dispatch_ms: 20, time_to_acceptance_ms: 100, time_to_first_assistant_ms: 250,
      time_to_first_output_ms: 10250, time_to_first_visible_part_ms: 10250, time_to_first_text_ms: 10250,
      time_to_first_tool_ms: null, time_to_first_tool_result_ms: null,
    });
    assert.doesNotMatch(JSON.stringify(result?.data), /private reply/);
  } finally {
    Date.now = now;
    globalThis.fetch = fetch;
    untrack();
    dispose();
    query.removeQueries({ queryKey: key, exact: true });
  }
});
