import "./dom-preload";
import { afterEach, expect, mock, test } from "bun:test";
import type { Session } from "@opencode-ai/sdk/v2/client";
import type { SessionComputerSelectResponse } from "@openwork/types/computer-picker";
import { FirstSendComputerError, publishDraftFirstSend } from "@/react-app/domains/session/chat/draft-first-send";
import { beginPendingConversation, createPendingConversation, pendingConversationAutoSendPayload, retryPendingConversation, usePendingConversationStore, withPendingSessionPublication } from "@/react-app/domains/session/chat/pending-conversation-store";
import { usePendingComputerStore } from "@/react-app/domains/session/surface/composer/pending-computer-store";
import { applyPendingSessionComputer } from "@/react-app/domains/session/surface/composer/use-session-computer";
import { applyCloudDraftComputer } from "@/react-app/domains/session/chat/cloud-draft-computer";
import { publishVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { cloudSessionDraftScope } from "@/react-app/domains/session/sync/draft-store";
import { consumeComposerAutoSendPayload, markComposerAutoSend } from "@/react-app/domains/session/surface/composer-auto-send";

const draftKey = "scope|workspace|new-chat";
const session: Session = {
  id: "ses_created", slug: "created", projectID: "workspace", directory: "/workspace",
  title: "New chat", version: "1", time: { created: 1, updated: 1 },
};
const response: SessionComputerSelectResponse = {
  status: "enabled", computers: [], selectedId: "studio", lockedReason: null,
  selected: true, message: "This chat now runs on Studio Mac.",
};

function clientWith(setSessionComputer: (workspaceId: string, sessionId: string, computerId: string) => Promise<SessionComputerSelectResponse>) {
  return { baseUrl: "http://localhost", getSessionComputers: async () => response, setSessionComputer };
}

afterEach(() => {
  publishVerifiedDenIdentity(null);
  usePendingComputerStore.setState({ choices: {} });
  usePendingConversationStore.setState({ conversations: {} });
});

const identity = { principalId: "member", organizationId: "org" };
const scope = cloudSessionDraftScope(identity)!;
const empty = { revision: null, computerId: null, label: null, folder: null };
const endpoint = { workspaceId: "cloud:org", opencodeBaseUrl: "https://example.test/v1/cloud/chats/engine/opencode2" };

test.each(["studio", null])("the Cloud first turn pins the saved revision for %s, even after an ambiguous selection", async computerId => {
  publishVerifiedDenIdentity(identity);
  const saved = { ...empty, computerId, revision: "confirmed" };
  const client = {
    getCloudChatBinding: mock(async () => saved),
    setCloudChatBinding: mock(async () => { throw new Error("Lost response"); }),
  };
  const access = { client, organizationId: "org", enabled: true };
  const submitted = { draft: "Hello", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null };
  const store = usePendingComputerStore.getState();
  store.choose(draftKey, { scope, computerId, label: computerId ?? "No computer" });
  const pending = beginPendingConversation({ scope, destination: { workspaceId: endpoint.workspaceId }, submitted }, draftKey);
  const create = mock(async () => ({ session }));
  const publish = mock(() => {});
  const onBound = mock(() => {});
  await createPendingConversation(pending.id, create, publish, ({ session }, key, retry) =>
    applyCloudDraftComputer(key, endpoint.workspaceId, session.id, access, { scope, retry, onBound }));
  expect(client.getCloudChatBinding).not.toHaveBeenCalled();
  expect(client.setCloudChatBinding).toHaveBeenCalledWith("org", session.id, { computerId, revision: null });
  expect(publish).not.toHaveBeenCalled();
  const visible = () => withPendingSessionPublication({ [endpoint.workspaceId]: [session] }, usePendingConversationStore.getState().conversations, scope);
  expect(visible()[endpoint.workspaceId]).toEqual([]);
  await retryPendingConversation(pending.id);
  expect(visible()[endpoint.workspaceId]).toEqual([session]);
  expect(onBound).toHaveBeenCalledWith(saved);
  expect(client.getCloudChatBinding).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);
  expect(client.setCloudChatBinding).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
  const payload = pendingConversationAutoSendPayload(usePendingConversationStore.getState().conversations[pending.id]!, endpoint, session.id);
  markComposerAutoSend(session.id, payload);
  expect(consumeComposerAutoSendPayload(session.id, payload.scopeKey)?.bindingRevision).toBe("confirmed");
});

test("an automatic workspace choice cannot follow an account switch during discovery", async () => {
  publishVerifiedDenIdentity(identity);
  const client = { getCloudChatBinding: mock(async () => empty), setCloudChatBinding: mock(async () => empty) };
  const apply = applyCloudDraftComputer(draftKey, endpoint.workspaceId, session.id, { client, organizationId: "org", enabled: true }, {
    scope, retry: false, onBound: () => {},
    defaultComputer: async () => {
      publishVerifiedDenIdentity({ ...identity, organizationId: "other" });
      return { id: "studio", label: "Studio" };
    },
  });
  await expect(apply).rejects.toThrow("account");
  expect(client.setCloudChatBinding).not.toHaveBeenCalled();
});

test("a draft cannot overwrite another selection or follow a changed Cloud account", async () => {
  publishVerifiedDenIdentity(identity);
  usePendingComputerStore.getState().choose(draftKey, { scope, computerId: "studio", label: "Studio" });
  const client = {
    getCloudChatBinding: mock(async () => ({ ...empty, computerId: "other", revision: "changed" })),
    setCloudChatBinding: mock(async () => empty),
  };
  const apply = () => applyCloudDraftComputer(draftKey, endpoint.workspaceId, session.id, { client, organizationId: "org", enabled: true });
  await expect(apply()).rejects.toThrow("computer changed");
  publishVerifiedDenIdentity({ ...identity, principalId: "other" });
  await expect(apply()).rejects.toThrow("account");
  expect(client.getCloudChatBinding).toHaveBeenCalledTimes(1);
  expect(client.setCloudChatBinding).not.toHaveBeenCalled();
});

test("waits for the selected computer before publishing the new chat", async () => {
  const publish = mock(() => {});
  const selection = Promise.withResolvers<SessionComputerSelectResponse>();
  const setSessionComputer = mock(() => selection.promise);
  const client = clientWith(setSessionComputer);
  usePendingComputerStore.getState().choose(draftKey, "studio");

  const handoff = publishDraftFirstSend(publish, () => applyPendingSessionComputer({
    client, workspaceId: "workspace", sessionId: session.id, draftKey,
  }));
  expect(setSessionComputer).toHaveBeenCalledWith("workspace", session.id, "studio");
  expect(publish).not.toHaveBeenCalled();
  selection.resolve(response);
  await handoff;
  expect(publish).toHaveBeenCalledTimes(1);
  expect(usePendingComputerStore.getState().choices[draftKey]).toBeUndefined();
});

test("keeps the failure sentence and never publishes if the computer cannot be applied", async () => {
  const publish = mock(() => {});
  const failure = new Error("Studio Mac is offline. Turn it on and try again.");
  const handoff = publishDraftFirstSend(publish, async () => { throw failure; });
  await expect(handoff).rejects.toThrow(FirstSendComputerError);
  await expect(handoff).rejects.toMatchObject({ message: failure.message, cause: failure });
  expect(publish).not.toHaveBeenCalled();
});

test("publishes without any request when no computer was chosen", async () => {
  const publish = mock(() => {});
  const setSessionComputer = mock(async () => response);
  const client = clientWith(setSessionComputer);
  await publishDraftFirstSend(publish, () => applyPendingSessionComputer({
    client, workspaceId: "workspace", sessionId: session.id, draftKey,
  }));
  expect(setSessionComputer).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledTimes(1);
});

test("a retry reapplies the original pending choice to the same session before marking it persisted", async () => {
  const message = "Studio Mac is offline. Turn it on and try again.";
  const setSessionComputer = mock(async () => response).mockResolvedValueOnce({ ...response, selected: false, message });
  const client = clientWith(setSessionComputer);
  const create = mock(async () => ({ session }));
  const publish = mock(() => {});
  const submitted = { draft: "Hello", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null };
  usePendingComputerStore.getState().choose(draftKey, "studio");
  const pending = beginPendingConversation({ scope: "scope", destination: { workspaceId: "workspace" }, submitted }, draftKey);
  usePendingComputerStore.getState().choose(draftKey, "travel");
  const entry = () => usePendingConversationStore.getState().conversations[pending.id];

  await createPendingConversation(pending.id, create, publish, ({ session }, draftKey) => applyPendingSessionComputer({
    client, workspaceId: "workspace", sessionId: session.id, draftKey,
  }));
  expect(entry()).toMatchObject({ phase: "creation-failed", error: { message }, submitted });
  expect(entry()?.sessionId).toBeUndefined();
  expect(publish).not.toHaveBeenCalled();
  expect(usePendingComputerStore.getState().choices[pending.computerDraftKey]).toBe("studio");

  await retryPendingConversation(pending.id);
  expect(create).toHaveBeenCalledTimes(1);
  expect(setSessionComputer.mock.calls).toEqual([["workspace", session.id, "studio"], ["workspace", session.id, "studio"]]);
  expect(entry()).toMatchObject({ phase: "persisted", sessionId: session.id, error: null });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(usePendingComputerStore.getState().choices).toEqual({ [draftKey]: "travel" });
});

test("a Persistent first turn is consumed once by the intended new session and carries no workspace default", async () => {
  const { setWorkspaceDefaultModel, readWorkspaceDefaultModel } = await import("@/react-app/kernel/model-config");
  const { workspaceDefaultModelPayload } = await import("@/react-app/kernel/workspace-default-model-sync");
  const persistent = {
    providerID: "openwork", modelID: "astra", variant: "ow_persist_" + "f".repeat(24),
    pin: "research:1:" + "d".repeat(64), current: () => true,
  };
  const submitted = { draft: "Hello", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null };
  const pending = beginPendingConversation({ scope, destination: { workspaceId: endpoint.workspaceId }, submitted, persistent }, draftKey);
  const payload = pendingConversationAutoSendPayload(pending, endpoint, session.id);
  markComposerAutoSend(session.id, payload);
  expect(consumeComposerAutoSendPayload(session.id, "other")).toBeFalsy();
  const send = consumeComposerAutoSendPayload(session.id, payload.scopeKey);
  expect(send?.persistent).toEqual(persistent);
  expect(send?.composer).not.toHaveProperty("persistent");
  expect(consumeComposerAutoSendPayload(session.id, payload.scopeKey)).toBeFalsy();
  const workspace = { profileId: "demo", runtime: "desktop", workspaceId: "research" };
  expect(setWorkspaceDefaultModel(workspace, persistent, persistent.variant)).toBe(false);
  expect(readWorkspaceDefaultModel(workspace)).toBeNull();
  expect(workspaceDefaultModelPayload(persistent, persistent.variant)).toEqual({ providerID: "openwork", modelID: "astra" });
});
