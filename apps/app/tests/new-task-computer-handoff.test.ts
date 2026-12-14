import { afterEach, expect, mock, test } from "bun:test";
import type { Session } from "@opencode-ai/sdk/v2/client";
import type { SessionComputerSelectResponse } from "@openwork/types/computer-picker";
import { FirstSendComputerError, publishDraftFirstSend } from "@/react-app/domains/session/chat/draft-first-send";
import { beginPendingConversation, createPendingConversation, retryPendingConversation, usePendingConversationStore } from "@/react-app/domains/session/chat/pending-conversation-store";
import { usePendingComputerStore } from "@/react-app/domains/session/surface/composer/pending-computer-store";
import { applyPendingSessionComputer } from "@/react-app/domains/session/surface/composer/use-session-computer";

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
  usePendingComputerStore.setState({ choices: {} });
  usePendingConversationStore.setState({ conversations: {} });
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
