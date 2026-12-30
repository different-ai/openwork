import { afterEach, expect, mock, test } from "bun:test";
import type { FilePartInput, TextPartInput } from "@opencode-ai/sdk/v2/client";
import { DenApiError, type DenClient } from "../src/app/lib/den";
import { isPromptAdmissionUnknown, promptAdmissionFailure } from "../src/app/lib/opencode";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { interruptSessionTurn } from "../src/app/lib/opencode-interruption";
import { deleteInboxItem, durableInboxKey, inboxComposerItems, restoreUndeliveredInput, verifyPromptAdmission } from "../src/react-app/domains/session/sync/durable-inbox";
import { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest } from "../src/react-app/domains/session/sync/session-sync";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { getComposerAttachments, getComposerDraft, restoreFailedComposer, useComposerStateStore, type ComposerSessionState } from "../src/react-app/domains/session/surface/composer-state-store";
import { CloudChatSendError } from "../src/react-app/kernel/cloud-chat-send";
import { CLOUD_ENGINE_PATH, registerCloudEngine } from "../src/react-app/kernel/cloud-engine";
import { listRouteSessions, v2RouteSessionList } from "../src/react-app/shell/route-workspaces";
import { setSessionArchived } from "../src/app/lib/opencode-session";

const baseUrl = `https://den.example.test${CLOUD_ENGINE_PATH}`;
const orgId = "org-a";
const sessionID = "ses_fixture";
const model = { providerID: "openwork", modelID: "model-a" };
const originalFetch = globalThis.fetch;
const disposers: Array<() => void> = [];
const dataUrl = (mime: string, data: string) => `data:${mime};base64,${data}`;
const textFile: FilePartInput = { type: "file", filename: "notes.txt", mime: "text/plain", url: dataUrl("text/plain", "YWJj") };
const hello: TextPartInput = { type: "text", text: "Hello" };

const messageOf = (error: unknown) => error instanceof Error ? error.message : null;

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const dispose of disposers.splice(0)) dispose();
});

function cloud(respond: (request: Request) => Response | Promise<Response> = () => new Response(null, { status: 404 })) {
  const engineRequests: string[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      engineRequests.push(`${request.method} ${new URL(request.url).pathname}`);
      return respond(request);
    },
  });
  const createCloudChat = mock<DenClient["createCloudChat"]>(async (_org, chat) => ({ sessionId: chat.sessionId, title: chat.title }));
  const getCloudChatBinding = mock<DenClient["getCloudChatBinding"]>(async () => ({
    computerId: "computer-a", revision: "rev-1", label: "Laptop", folder: "/work",
  }));
  const remoteSessionAction = mock<DenClient["remoteSessionAction"]>(async (_org, _action, input) => ({
    state: "accepted", sessionId: input.sessionId, messageId: input.messageId,
  }));
  const dispose = registerCloudEngine({ baseUrl, orgId, token: "token-a", den: { createCloudChat, getCloudChatBinding, remoteSessionAction } });
  disposers.push(dispose);
  return { client: createClientV2(baseUrl, undefined, {}), createCloudChat, getCloudChatBinding, remoteSessionAction, engineRequests, dispose };
}

test("create starts a Cloud chat through Den and returns a native-shaped session", async () => {
  const { client, createCloudChat, engineRequests } = cloud();
  const created = await client.session.create({ title: "  Plan   the week  ", model: { providerID: "openwork", id: "model-a" } });
  const [org, chat] = createCloudChat.mock.calls[0] ?? [];
  expect(org).toBe(orgId);
  expect(chat?.sessionId).toMatch(/^ses_[a-f0-9]{32}$/);
  expect(chat?.title).toBe("Plan the week");
  expect(created.data).toMatchObject({ id: chat?.sessionId, slug: chat?.sessionId, title: "Plan the week", version: "v2" });
  expect(created.data?.time.created).toBeGreaterThan(0);
  expect(created.data?.time.updated).toBe(created.data?.time.created);

  const untitled = await client.session.create();
  expect(createCloudChat.mock.calls[1]?.[1].title).toBe("New chat");
  expect(untitled.data?.title).toBe("New chat");
  expect(createCloudChat).toHaveBeenCalledTimes(2);
  expect(engineRequests).toEqual([]);
});

test("a create Den refuses or cannot confirm is returned as an error", async () => {
  const { client, createCloudChat, engineRequests } = cloud();
  const refused = new DenApiError(403, "openwork_web_access_required", "Ask an admin for access.");
  createCloudChat.mockRejectedValueOnce(refused);
  const denied = await client.session.create({ title: "Plan" });
  expect(denied.error).toBe(refused);
  expect(denied.response.status).toBe(403);

  createCloudChat.mockResolvedValueOnce({ sessionId: "ses_other", title: "Plan" });
  const unconfirmed = await client.session.create({ title: "Plan" });
  expect(unconfirmed.error).toMatchObject({ message: "Couldn’t confirm the Cloud chat. Try again." });
  expect(engineRequests).toEqual([]);
});

test("Cloud offers only supported commands and sends slash drafts through the guarded chat path", async () => {
  const { resolveChatCommand } = await import("../src/react-app/domains/session/sync/unknown-command");
  const { draftToParts } = await import("../src/react-app/domains/session/sync/draft-parts");
  const { client, engineRequests, remoteSessionAction } = cloud();
  const commands = await client.command.list();
  expect(commands.data?.map(item => item.name).sort()).toEqual(["init", "review"]);
  const list = async () => { throw new Error("No native command lookup"); };
  for (const [name, note] of [["review", "uncommitted"], ["init", "AGENTS.md"], ["goal", "no command ran"]] as const) {
    const text = `/${name} feature`;
    const draft = await resolveChatCommand(baseUrl, {
      mode: "prompt", attachments: [], text, parts: [{ type: "text", text }],
      command: { name, arguments: "feature" },
    }, list);
    expect(draft.command).toBeUndefined();
    const parts = await draftToParts(draft, "", sessionID, null);
    const result = await client.session.promptAsync({ sessionID, model, messageID: `msg_${name}`, parts });
    expect(result.error).toBeUndefined();
    const input = remoteSessionAction.mock.calls.at(-1)?.[2];
    expect(input).toMatchObject({ prompt: text, expectedBindingRevision: "rev-1", messageId: `msg_${name}` });
    expect(input?.promptContext).toContain(note);
  }
  expect(remoteSessionAction).toHaveBeenCalledTimes(3);
  expect(engineRequests).toEqual([]);
});

test("a Cloud skill from a file is resolved through the member Library without sending local paths or synthetic text", async () => {
  const { client, remoteSessionAction, engineRequests } = cloud();
  const skill = { type: "text" as const, synthetic: true, text: "untrusted file contents",
    metadata: { openworkSelectedSkill: { name: "weekly-review", path: "/local/skills/weekly-review" } } };
  const result = await client.session.promptAsync({
    sessionID, model, messageID: "msg_skill",
    parts: [{ type: "text", text: "Review these changes" }, skill, skill],
  });
  expect(result.error).toBeUndefined();
  const input = remoteSessionAction.mock.calls[0]?.[2];
  expect(input).toMatchObject({ prompt: "Review these changes", messageId: "msg_skill", expectedBindingRevision: "rev-1" });
  const context = input?.promptContext;
  expect(context).toContain("cloud_skill_list");
  expect(context).toContain("cloud_skill_get");
  expect(context?.match(/weekly-review/g)).toHaveLength(1);
  expect(JSON.stringify(input)).not.toContain("/local/");
  expect(JSON.stringify(input)).not.toContain("untrusted file contents");
  expect(engineRequests).toEqual([]);
});

test("a code block in a Cloud chat uses one normal turn on the selected computer with no native shell request", async () => {
  const { commandDraft } = await import("../src/react-app/domains/session/surface/run-command-prompt");
  const { client, remoteSessionAction, engineRequests } = cloud();
  const draft = commandDraft("git status", "msg_code", client, baseUrl);
  expect(draft.mode).toBe("prompt");
  const sent = await client.session.promptAsync({ sessionID, model, messageID: draft.messageId, parts: draft.parts });
  expect(sent.error).toBeUndefined();
  expect(remoteSessionAction).toHaveBeenCalledTimes(1);
  expect(remoteSessionAction.mock.calls[0]?.[2]).toMatchObject({
    prompt: "Run this command, then continue from its output:\n\n```bash\ngit status\n```",
    messageId: "msg_code", expectedBindingRevision: "rev-1",
  });
  expect(engineRequests).toEqual([]);
  const local = "http://127.0.0.1:9/workspace/ws_1/opencode2";
  const localDraft = commandDraft("git status", "msg_native", createClientV2(local, "/tmp/ws", {}), local);
  expect(localDraft).toMatchObject({ mode: "shell", text: "git status" });
});

test("prompt sends the exact safeguarded Den request with the chat's current binding revision", async () => {
  const { client, getCloudChatBinding, remoteSessionAction, engineRequests } = cloud();
  const result = await client.session.promptAsync({
    sessionID, messageID: "msg_given", model, agent: "plan", system: "Local context", variant: "high",
    parts: [
      { type: "text", text: "Read " },
      textFile,
      { type: "text", text: "this" },
      { type: "text", synthetic: true, text: "Use the attached notes." },
      { type: "file", filename: "photo.png", mime: "IMAGE/PNG", url: dataUrl("image/png", "AQID") },
    ],
  });
  expect(result.error).toBeUndefined();
  expect(result.data).toEqual({});
  expect(getCloudChatBinding.mock.calls.map(([org, id]) => [org, id])).toEqual([[orgId, sessionID]]);
  expect(remoteSessionAction.mock.calls.map(([org, action, input]) => [org, action, input])).toEqual([[orgId, "send", {
    sessionId: sessionID,
    cloudChat: true,
    prompt: "Read this",
    messageId: "msg_given",
    expectedBindingRevision: "rev-1",
    files: [
      { name: "notes.txt", mime: "text/plain", data: "YWJj" },
      { name: "photo.png", mime: "image/png", data: "AQID" },
    ],
    promptContext: "Use the attached notes.",
    model: { providerId: "openwork", modelId: "model-a" },
    agent: "plan",
  }]]);
  expect(engineRequests).toEqual([]);
});

test("prompt mints a message id, honours a supplied binding revision and names a lone attachment", async () => {
  const { client, getCloudChatBinding, remoteSessionAction } = cloud();
  const result = await client.session.promptAsync({ sessionID, expectedBindingRevision: null, parts: [textFile] });
  expect(result.error).toBeUndefined();
  expect(getCloudChatBinding).not.toHaveBeenCalled();
  const input = remoteSessionAction.mock.calls[0]?.[2];
  expect(input?.messageId).toMatch(/^msg_[0-9a-f]{26}$/);
  expect(input).toEqual({
    sessionId: sessionID, cloudChat: true, prompt: "See the attached file.", messageId: input?.messageId,
    expectedBindingRevision: null, files: [{ name: "notes.txt", mime: "text/plain", data: "YWJj" }],
  });
});

test("a chat without the Computers feature sends with no binding, an unverified binding sends nothing", async () => {
  const { client, getCloudChatBinding, remoteSessionAction } = cloud();
  getCloudChatBinding.mockRejectedValueOnce(new DenApiError(404, "feature_disabled", "Request failed with 404."));
  expect((await client.session.promptAsync({ sessionID, model, parts: [{ type: "text", text: "Hello" }] })).error).toBeUndefined();
  expect(remoteSessionAction.mock.calls[0]?.[2].expectedBindingRevision).toBeNull();

  getCloudChatBinding.mockRejectedValueOnce(new DenApiError(503, "request_failed", "Request failed with 503."));
  const unverified = await client.session.promptAsync({ sessionID, model, parts: [{ type: "text", text: "Hello" }] });
  expect(unverified.error).toMatchObject({ message: "Couldn’t verify the computer selection. Check it before sending again." });
  expect(remoteSessionAction).toHaveBeenCalledTimes(1);
});

test("a path named in the message is sent as text, not refused as a missing device file", async () => {
  const { client, remoteSessionAction } = cloud();
  const sent = await client.session.promptAsync({ sessionID, model, parts: [
    { type: "text", text: "write /shared/style.css with body { color: red }" },
    { type: "file", mime: "text/plain", filename: "style.css", url: "file:///shared/style.css" },
  ] });
  expect(sent.error).toBeUndefined();
  expect(remoteSessionAction).toHaveBeenCalledTimes(1);
  expect(remoteSessionAction.mock.calls[0]?.[2]).toMatchObject({ prompt: "write /shared/style.css with body { color: red }" });
  expect(remoteSessionAction.mock.calls[0]?.[2].files).toBeUndefined();
});

test("agents, models, files and empty messages Cloud cannot take fail before any request", async () => {
  const { client, getCloudChatBinding, remoteSessionAction, engineRequests } = cloud();
  const send = async (input: Omit<Parameters<typeof client.session.promptAsync>[0], "sessionID">) =>
    messageOf((await client.session.promptAsync({ sessionID, model, ...input })).error);
  const megabyte = "AAAA".repeat(349_526);

  expect(await send({ parts: [hello], agent: "explore" })).toBe("This agent isn’t available in Cloud. Choose another agent before sending.");
  expect(await send({ parts: [hello], model: { providerID: "anthropic", modelID: "claude" } }))
    .toBe("This model isn’t available in Cloud. Choose another model before sending.");
  expect(await send({ parts: [] })).toBe("Write a message or attach a file before sending.");
  expect(await send({ parts: [{ type: "text", text: "x".repeat(100_001) }] })).toBe("This message is too long. Shorten it and try again.");
  expect(await send({ parts: Array.from({ length: 21 }, () => textFile) })).toBe("Send up to 20 attachments at a time.");
  expect(await send({ parts: Array.from({ length: 11 }, (_, index) => ({ ...textFile, filename: `${index}.bin`, url: dataUrl("text/plain", megabyte.repeat(2)) })) }))
    .toBe("Attachments are over 20 MiB in total. Remove a file or choose a smaller one.");
  expect(await send({ parts: [hello, { ...textFile, url: "blob:http://localhost/notes" }] })).toBe("Attach these files from your device before sending to Cloud.");
  expect(await send({ parts: [hello, { ...textFile, filename: "bad/name.txt" }] }))
    .toBe("An attachment has an unsupported file name or type. Rename or replace it and try again.");
  expect(await send({ parts: [hello, { type: "text", synthetic: true, text: "c".repeat(100_001) }] }))
    .toBe("The selected context is too large. Select fewer items and try again.");

  expect(getCloudChatBinding).not.toHaveBeenCalled();
  expect(remoteSessionAction).not.toHaveBeenCalled();
  expect(engineRequests).toEqual([]);
});

test("a busy chat or changed binding surfaces a typed conflict and is sent once", async () => {
  const { client, remoteSessionAction } = cloud();
  const prompt = () => client.session.promptAsync({ sessionID, messageID: "msg_given", model, parts: [{ type: "text", text: "Hello" }] });

  remoteSessionAction.mockRejectedValueOnce(new DenApiError(409, "binding_changed", "The Computer selection changed. Refresh and try again."));
  const changed = await prompt();
  expect(changed.error).toBeInstanceOf(CloudChatSendError);
  expect(changed.error).toMatchObject({ code: "binding_changed", status: 409, message: "The Computer selection changed. Refresh and try again." });
  expect(changed.response.status).toBe(409);

  remoteSessionAction.mockResolvedValueOnce({
    error: "cloud_run_busy", message: "Wait for the current turn to finish before sending another message.", retryable: false,
  });
  const busy = await prompt();
  expect(busy.error).toBeInstanceOf(CloudChatSendError);
  expect(busy.error).toMatchObject({ code: "cloud_run_busy", status: 409, message: "Wait for the current turn to finish before sending another message." });
  expect(busy.response.status).toBe(409);
  expect(remoteSessionAction).toHaveBeenCalledTimes(2);
});

test("a send whose outcome is unknown throws the admission-unknown error and is never replayed", async () => {
  const { client, remoteSessionAction } = cloud();
  const prompt = () => client.session.promptAsync({ sessionID, messageID: "msg_given", model, parts: [{ type: "text", text: "Hello" }] });
  const outcomes: Array<() => Promise<unknown>> = [
    async () => { throw new TypeError("network down"); },
    async () => { throw new DenApiError(503, "cloud_chat_unavailable", "Couldn’t reach your Cloud chats. Try again."); },
    async () => ({ error: "cloud_run_outcome_unknown", message: "Cloud chat did not confirm this turn.", retryable: false }),
    async () => ({ state: "pending", requestId: "req_1" }),
    async () => ({ state: "accepted", sessionId: sessionID, messageId: "msg_other" }),
  ];
  const codes: unknown[] = [];
  for (const outcome of outcomes) {
    remoteSessionAction.mockImplementationOnce(outcome);
    const error = await prompt().then(() => null, (thrown: unknown) => thrown);
    if (!isPromptAdmissionUnknown(error)) throw new Error("Expected an unknown admission");
    expect(error.messageID).toBe("msg_given");
    const cause = promptAdmissionFailure(error);
    codes.push(cause instanceof CloudChatSendError ? cause.code : null);
  }
  expect(codes).toEqual(["request_failed", "cloud_chat_unavailable", "cloud_run_outcome_unknown", "cloud_chat_unavailable", "unconfirmed_send"]);
  expect(remoteSessionAction).toHaveBeenCalledTimes(outcomes.length);
});

test("delete uses the registered member engine and requires confirmation", async () => {
  const { client, engineRequests } = cloud(request => {
    expect(request.headers.get("x-openwork-org-id")).toBe(orgId);
    expect(request.headers.get("Authorization")).toBe("Bearer token-a");
    expect(request.body).toBeNull();
    return engineRequests.length === 1
      ? Response.json({ error: "cloud_run_busy", message: "Wait for the current turn to finish.", retryable: false }, { status: 409 })
      : new Response(null, { status: 204 });
  });
  await expect(client.session.delete({ sessionID })).rejects.toMatchObject({
    status: 409, code: "cloud_run_busy", message: "Wait for the current turn to finish.", retryable: false,
  });
  expect((await client.session.delete({ sessionID })).data).toBe(true);
  expect((await client.session.delete({ sessionID: "ses_bad/../ses_other" })).error).toBeDefined();
  expect(engineRequests).toEqual(Array(2).fill(`DELETE ${CLOUD_ENGINE_PATH}/api/session/${sessionID}`));
});

test("a disposed registration sends nothing", async () => {
  const { client, createCloudChat, remoteSessionAction, engineRequests, dispose } = cloud();
  dispose();
  const removed = await client.session.delete({ sessionID });
  expect(removed.error).toMatchObject({ message: "Cloud engine registration is no longer active." });
  const prompted = await client.session.promptAsync({ sessionID, model, parts: [{ type: "text", text: "Hello" }] });
  const created = await client.session.create({ title: "Plan" });
  expect(prompted.error).toMatchObject({ message: "Cloud engine registration is no longer active." });
  expect(created.error).toMatchObject({ message: "Cloud engine registration is no longer active." });
  expect(createCloudChat).not.toHaveBeenCalled();
  expect(remoteSessionAction).not.toHaveBeenCalled();
  expect(engineRequests).toEqual([]);
});

test.each(["queue", "steer"] satisfies Array<"queue" | "steer">)("a busy send uses %s and equal retries keep the original identity, files and revision", async (delivery) => {
  const { client, remoteSessionAction, getCloudChatBinding, engineRequests } = cloud();
  const messageID = "msg_queued";
  const receipt = delivery === "queue" ? { queued: true, position: 2, messageId: messageID } : { steered: true, messageId: messageID };
  const request = { sessionID, messageID, delivery, expectedBindingRevision: "rev-at-click", model,
    parts: [hello, { ...textFile, path: "folder/notes.txt" }],
  };
  remoteSessionAction.mockResolvedValue(receipt);
  for (const attempt of [1, 2]) {
    const result = await client.session.promptAsync(request);
    expect(result.response.status).toBe(202);
    expect(result.data).toEqual({});
    expect(remoteSessionAction).toHaveBeenCalledTimes(attempt);
  }
  expect(remoteSessionAction.mock.calls[0]?.[2]).toEqual(remoteSessionAction.mock.calls[1]?.[2]);
  expect(remoteSessionAction.mock.calls[0]?.[2]).toEqual({
    sessionId: sessionID, messageId: messageID, cloudChat: true, delivery, expectedBindingRevision: "rev-at-click", prompt: "Hello",
    files: [{ name: "notes.txt", path: "folder/notes.txt", mime: "text/plain", data: "YWJj" }],
    model: { providerId: "openwork", modelId: "model-a" },
  });
  expect(getCloudChatBinding).not.toHaveBeenCalled();
  expect(engineRequests).toEqual([]);
});

function composerFixture(): ComposerSessionState {
  const file = new File(["notes"], "notes.txt", { type: "text/plain" });
  return { draft: "Keep this", attachments: [{ id: "local", name: file.name, mimeType: file.type, size: file.size, kind: "file", file, path: "folder/notes.txt" }],
    mentions: {}, pasteParts: [], revertMessageId: null };
}

test("an older server rejects the queue once; direct-send recovery keeps the original editable draft and file", async () => {
  const { client, remoteSessionAction } = cloud();
  const draft = composerFixture();
  const owner = "busy-owner";
  const state = useComposerStateStore.getState();
  state.clearSession(sessionID);
  remoteSessionAction.mockRejectedValueOnce(new DenApiError(409, "cloud_run_busy", "Wait for the current turn to finish before sending another message."));
  const result = await client.session.promptAsync({ sessionID, messageID: "msg_busy", delivery: "queue", expectedBindingRevision: null, parts: [hello, textFile] });
  expect(result.error).toMatchObject({ code: "cloud_run_busy", message: "Wait for the current turn to finish before sending another message." });
  expect(result.response.status).toBe(409);
  expect(remoteSessionAction).toHaveBeenCalledTimes(1);
  expect(restoreFailedComposer({ sessionId: sessionID, owner, draft, cleared: useComposerStateStore.getState().sessions[sessionID], scope: null })).toBe("composer");
  const restored = useComposerStateStore.getState();
  expect(getComposerDraft(restored, sessionID)).toBe(draft.draft);
  expect(getComposerAttachments(restored, sessionID)).toEqual(draft.attachments);
  state.clearSession(sessionID);
});

const queueEntries = [
  { type: "user", id: "msg_first", payload: { text: "First" } },
  { type: "user", id: "msg_held", status: "held", reason: "binding_changed", payload: { text: "Keep this", files: [{ name: "notes.txt", path: "folder/notes.txt" }] } },
];

test("the server inbox hydrates a second client; inbox events invalidate its queue without inserting a transcript bubble", async () => {
  const wireEvents = ["enqueued", "held", "delivered", "cancelled"].map((type) => `data: ${JSON.stringify({
    type: `session.inbox.${type}`, data: { sessionID, inboxID: "msg_held", item: queueEntries[1] },
  })}\n\n`).join("");
  const { client, engineRequests } = cloud((request) => new URL(request.url).pathname.endsWith("/event")
    ? new Response(wireEvents, { headers: { "content-type": "text/event-stream" } }) : Response.json({ data: queueEntries }));
  const secondTab = createClientV2(baseUrl, undefined, {});
  const list = await secondTab.listUndeliveredInput(sessionID);
  expect(inboxComposerItems(list.data ?? [])).toEqual([
    { id: "msg_first", draft: { mode: "prompt", text: "First", messageId: "msg_first", parts: [], attachments: [] }, attachmentNames: [] },
    { id: "msg_held", draft: { mode: "prompt", text: "Keep this", messageId: "msg_held", parts: [], attachments: [] }, attachmentNames: ["folder/notes.txt"], held: "binding_changed" },
  ]);
  const workspaceId = "cloud:inbox-fixture";
  const sync = { baseUrl, workspaceId, openworkToken: "fixture" };
  const dispose = __createWorkspaceSessionSyncForTest(sync);
  const cache = getReactQueryClient();
  const queryKey = [...durableInboxKey(workspaceId, sessionID), "second-tab"];
  const { stream } = await client.event.subscribe();
  let changed = 0;
  try {
    for await (const event of stream) {
      if (event.type === "openwork.message.refresh" || event.type === "server.heartbeat") continue;
      expect(event.type).toBe("openwork.inbox.changed");
      cache.setQueryData(queryKey, list.data);
      await new Promise<void>((resolve) => {
        const unsubscribe = cache.getQueryCache().subscribe(() => {
          if (!cache.getQueryState(queryKey)?.isInvalidated) return;
          unsubscribe();
          resolve();
        });
        __applySessionSyncEventForTest(sync, event);
      });
      expect(cache.getQueryState(queryKey)?.isInvalidated).toBe(true);
      changed++;
    }
    expect(changed).toBe(4);
    expect(engineRequests).toEqual([`GET ${CLOUD_ENGINE_PATH}/api/session/${sessionID}/inbox`, `GET ${CLOUD_ENGINE_PATH}/api/event`]);
  } finally {
    dispose();
    cache.removeQueries({ queryKey });
  }
});

test("removing stops at a delete and withdrawing a held item restores local attachment bytes", async () => {
  const { client, engineRequests, remoteSessionAction } = cloud(() => new Response(null, { status: 204 }));
  const owner = "held-owner";
  const draft = composerFixture();
  const state = useComposerStateStore.getState();
  state.clearSession(sessionID);
  state.setDraft(sessionID, "An unsent draft");
  useComposerStateStore.setState({ pendingMessages: { [owner]: [{
    composer: draft, draft: { text: draft.draft, messageId: "msg_held", mode: "prompt", parts: [], attachments: draft.attachments },
    settled: true, previousMessageIds: [], submissionMessageIds: [],
  }] } });
  expect(await deleteInboxItem(client, sessionID, "msg_first")).toBe(true);
  expect(await deleteInboxItem(client, sessionID, "msg_held")).toBe(true);
  restoreUndeliveredInput(sessionID, owner, [{ id: "msg_held", text: "Keep this", reason: "binding_changed" }]);
  const restored = useComposerStateStore.getState();
  expect(getComposerDraft(restored, sessionID)).toBe("An unsent draft\n\nKeep this");
  expect(getComposerAttachments(restored, sessionID)).toEqual(draft.attachments);
  expect(restored.pendingMessages[owner]).toEqual([]);
  expect(engineRequests).toEqual(["msg_first", "msg_held"].map(id => `DELETE ${CLOUD_ENGINE_PATH}/api/session/${sessionID}/inbox/${id}`));
  expect(remoteSessionAction).not.toHaveBeenCalled();
  state.clearSession(sessionID);
});

test.each(["atomic", "legacy ignores", "legacy declines", "unconfirmed", "invalid receipt"])("Stop uses the confirmed queue result (%s)", async (mode) => {
  const interrupt = `POST ${CLOUD_ENGINE_PATH}/api/session/${sessionID}/interrupt`;
  const deletes = ["msg_first", "msg_held"].map(id => `DELETE ${CLOUD_ENGINE_PATH}/api/session/${sessionID}/inbox/${id}`);
  const bodies: unknown[] = [];
  const { client, engineRequests, remoteSessionAction } = cloud(async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    if (path.endsWith("/interrupt")) {
      const body = await request.json();
      bodies.push(body);
      if (mode === "unconfirmed") throw new Error("Connection dropped");
      if (mode === "atomic") return Response.json({ interrupted: true, withdrawnInboxIds: ["msg_held"] });
      if (mode === "invalid receipt") return Response.json({ interrupted: true, withdrawnInboxIds: ["msg_other"] });
      if (mode === "legacy declines" && bodies.length === 1) return Response.json({ error: "invalid_request" }, { status: 400 });
      return Response.json({ data: { interrupted: true } });
    }
    if (path.endsWith("/inbox")) return Response.json({ data: queueEntries });
    if (path.endsWith("/active")) return Response.json({ data: {} });
    if (path.endsWith(`/${sessionID}`)) return Response.json({ data: { id: sessionID, title: "Fixture", time: { created: 1, updated: 1 } } });
    return Response.json({ data: [] });
  });
  const restoredIds: string[] = [];
  const pending = interruptSessionTurn(baseUrl, client, sessionID, undefined, {
    durableInbox: { restore: items => restoredIds.push(...items.map(({ id }) => id)) },
  });
  const uncertain = mode === "unconfirmed" || mode === "invalid receipt";
  if (uncertain) await expect(pending).rejects.toBeInstanceOf(Error);
  else await pending;
  expect(bodies).toEqual([{ withdrawInboxIds: ["msg_first", "msg_held"] }, ...(mode === "legacy declines" ? [{}] : [])]);
  expect(restoredIds).toEqual(uncertain ? [] : mode === "atomic" ? ["msg_held"] : ["msg_first", "msg_held"]);
  expect(engineRequests.filter(request => /^(DELETE|POST) /.test(request))).toEqual([
    interrupt, ...(mode.startsWith("legacy") ? deletes : []), ...(mode === "legacy declines" ? [interrupt] : []),
  ]);
  expect(remoteSessionAction).not.toHaveBeenCalled();
});

test("an unknown queue admission is checked by stable id and absence never triggers a resend", async () => {
  const { client, remoteSessionAction } = cloud((request) => new URL(request.url).pathname.endsWith("/inbox")
    ? Response.json({ data: queueEntries }) : new Response(null, { status: 404 }));
  remoteSessionAction.mockRejectedValueOnce(new TypeError("connection lost"));
  await expect(client.session.promptAsync({ sessionID, messageID: "msg_held", parts: [hello], delivery: "queue" })).rejects.toMatchObject({ messageID: "msg_held" });
  expect(await verifyPromptAdmission(client, sessionID, "msg_held")).toBe("accepted");
  expect(await verifyPromptAdmission(client, sessionID, "msg_not_seen")).toBe("unknown");
  expect(remoteSessionAction).toHaveBeenCalledTimes(1);
});

test("Cloud archive and restore preserve archive state and merge both lists without a version probe", async () => {
  let archived = false;
  const requests: string[] = [];
  const archivedAt = 8;
  const item = () => ({ id: sessionID, version: "unknown", location: { directory: "/shared" }, title: "Fixture", time: { created: 1, updated: 8, ...(archived ? { archived: archivedAt } : {}) } });
  const { client } = cloud(async (request) => {
    const url = new URL(request.url);
    const path = url.pathname.slice(CLOUD_ENGINE_PATH.length);
    requests.push(`${request.method} ${path}${url.search}`);
    if (path === "/api/info") return Response.json({ data: { version: "unknown" } });
    if (path === "/api/session") return Response.json({ data: archived === (url.searchParams.get("archived") === "true") ? [item()] : [], cursor: { next: null } });
    if (request.method === "PATCH") {
      archived = (await request.json()).archived === true;
      return Response.json({ data: item() });
    }
    return Response.json({ data: item() });
  });
  const mountedBaseUrl = baseUrl.replace(/\/opencode2$/, "");
  const endpoint = { baseUrl: mountedBaseUrl, token: "fixture", workspaceId: "cloud:fixture", client: null, mountedBaseUrl, opencodeBaseUrl: baseUrl };
  expect((await setSessionArchived(client, sessionID, true)).time.archived).toBe(archivedAt);
  const saved = (await client.session.get({ sessionID })).data;
  expect(saved?.directory).toBe("");
  expect(saved?.time.archived).toBe(archivedAt);
  expect((await client.listSessionsPage()).data).toEqual([]);
  expect((await listRouteSessions(endpoint, v2RouteSessionList)).map(({ time }) => time.archived)).toEqual([archivedAt]);
  expect((await setSessionArchived(client, sessionID, false)).time.archived).toBeUndefined();
  expect((await client.listSessionsPage({ archived: true })).data).toEqual([]);
  expect((await listRouteSessions(endpoint, v2RouteSessionList)).map(({ time }) => time.archived)).toEqual([undefined]);
  expect(requests).toEqual([
    `PATCH /api/session/${sessionID}`, `GET /api/session/${sessionID}`, "GET /api/session",
    "GET /api/session?limit=200", "GET /api/session?limit=200&archived=true", `PATCH /api/session/${sessionID}`,
    "GET /api/session?archived=true", "GET /api/session?limit=200", "GET /api/session?limit=200&archived=true",
  ]);
});

test("a Cloud engine registered without a Den client keeps the native routes", async () => {
  const requests: string[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(`${request.method} ${new URL(request.url).pathname.slice(CLOUD_ENGINE_PATH.length)}`);
      return new Response(null, { status: 404 });
    },
  });
  disposers.push(registerCloudEngine({ baseUrl, orgId, token: "token-a" }));
  const client = createClientV2(baseUrl, undefined, {});
  await expect(client.session.create({ title: "Plan" })).rejects.toMatchObject({ status: 404, code: "cloud_engine_request_failed" });
  await expect(client.session.delete({ sessionID })).rejects.toMatchObject({ status: 404, code: "cloud_engine_request_failed" });
  expect(requests).toEqual(["POST /api/session", `DELETE /api/session/${sessionID}`]);
});

test("V2 Cloud forwards only the selected Persistent variant to the authenticated send and fails closed after a capability change", async () => {
  const variant = "ow_persist_" + "a".repeat(24);
  const pin = "research:1:" + "a".repeat(64);
  let active = true;
  const { client, remoteSessionAction, engineRequests } = cloud(request => {
    expect(request.method).toBe("GET");
    expect(new URL(request.url).pathname.endsWith("/api/model")).toBe(true);
    return Response.json({ data: [{ id: model.modelID, providerID: model.providerID, enabled: true,
      variants: active ? [{ id: variant, settings: { openworkPersistent: pin } }] : [] }] });
  });
  const persistent = { ...model, variant, pin, current: () => true };
  const message = { sessionID, messageID: "msg_persistent", model, variant, persistent, parts: [hello] };
  expect((await client.session.promptAsync(message)).error).toBeUndefined();
  expect(remoteSessionAction.mock.calls[0]?.slice(0, 3)).toEqual([orgId, "send", {
    sessionId: sessionID, cloudChat: true, prompt: "Hello", messageId: message.messageID, expectedBindingRevision: "rev-1",
    model: { providerId: "openwork", modelId: model.modelID, variant },
  }]);
  active = false;
  expect((await client.session.promptAsync(message)).error).toMatchObject({ operation: "model.persistent" });
  expect(remoteSessionAction).toHaveBeenCalledTimes(1);
  expect(engineRequests).toHaveLength(2);
});

test("a linked Cloud chat keeps its parent when promoted and restored, without writing arbitrary metadata", async () => {
  const parentID = "ses_parent";
  const route = CLOUD_ENGINE_PATH + "/api/session/";
  let link = { kind: "side", parentID, owned: true as boolean | undefined };
  const side = () => Response.json({ data: { id: "ses_side", title: "Notes", metadata: { openworkSessionLink: link, other: "keep" } } });
  const { client, engineRequests, createCloudChat } = cloud(async request => {
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path === route + parentID + "/side-chat") {
      expect(await request.json()).toEqual({ title: "Notes", owned: true });
      return side();
    }
    if (request.method === "PATCH" && path === route + "ses_side/side-chat") {
      const body = await request.json();
      expect(body).toEqual({ parentID, owned: !link.owned });
      link = { ...link, owned: body.owned || undefined };
      return side();
    }
    if (request.method === "GET" && path === route + "ses_side") return side();
    return new Response(null, { status: 404 });
  });
  const created = await client.session.create({ title: "Notes", link: { kind: "side", parentID, owned: true } });
  expect(created.data).toMatchObject({ id: "ses_side", openworkSessionLink: { kind: "side", parentID, owned: true } });
  await client.clearSessionSideChatOwnership("ses_side", parentID);
  expect(link.owned).toBeUndefined();
  await client.restoreSessionSideChatOwnership("ses_side", parentID);
  expect(link.owned).toBe(true);
  expect(engineRequests.filter(path => path.startsWith("PATCH"))).toHaveLength(2);
  expect(createCloudChat).not.toHaveBeenCalled();
});

test("Cloud never substitutes an unrelated chat or accepts a mismatched link", async () => {
  const { client, createCloudChat, engineRequests } = cloud(() => Response.json({ data: { id: "ses_other", title: "Wrong" } }));
  for (const link of [{ kind: "sub", parentID: "ses_parent" }, { kind: "side", parentID: "../bad" }] as const) {
    expect((await client.session.create({ link })).error).toBeDefined();
  }
  expect(engineRequests).toEqual([]);
  const result = await client.session.create({ link: { kind: "side", parentID: "ses_parent" } });
  expect(result.error).toBeDefined();
  expect(engineRequests).toHaveLength(1);
  expect(createCloudChat).not.toHaveBeenCalled();
});
