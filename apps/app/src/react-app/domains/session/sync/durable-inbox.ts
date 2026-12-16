import { skipToken, useQuery, type QueryClient } from "@tanstack/react-query";
import type { Client } from "@/app/types";
import { hasAcceptedPromptMessage, readPromptAdmission, unwrap } from "@/app/lib/opencode";
import { isOpencodeV2Client, type OpencodeV2Client, type PromptDelivery, type UndeliveredInput } from "@/app/lib/opencode-v2-adapter";
import { getComposerAttachments, getComposerDraft, getComposerMentions, getComposerPasteParts, useComposerStateStore, type ComposerSessionState, type QueuedComposerItem } from "../surface/composer-state-store";
import { composerWithWithdrawnFollowUps } from "../surface/composer/undelivered-follow-ups";

export type DurablePrompt = { delivery: PromptDelivery; expectedBindingRevision: string | null | undefined };

export const durableInboxKey = (workspaceId: string, sessionId?: string) =>
  sessionId === undefined ? ["durable-inbox", workspaceId] : ["durable-inbox", workspaceId, sessionId];

export async function refreshDurableInbox(client: QueryClient, workspaceId: string, sessionId?: string) {
  const queryKey = durableInboxKey(workspaceId, sessionId);
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey });
}

export function useDurableInbox(client: OpencodeV2Client | null, workspaceId: string, sessionId: string, owner: string) {
  return useQuery({
    queryKey: [...durableInboxKey(workspaceId, sessionId), owner],
    queryFn: client ? async ({ signal }) => unwrap(await client.listUndeliveredInput(sessionId, { signal })) : skipToken,
    retry: false,
    refetchOnWindowFocus: "always",
  });
}

export function inboxComposerItems(input: readonly UndeliveredInput[]): QueuedComposerItem[] {
  return input.map(({ id, text, attachmentNames, reason }) => ({
    id, draft: { text, mode: "prompt", parts: [], attachments: [], messageId: id }, attachmentNames,
    ...(reason ? { held: reason === "binding_changed" ? "binding_changed" : "not_sent" } : {}),
  }));
}

export async function verifyPromptAdmission(client: Client, sessionId: string, messageId: string) {
  if (!isOpencodeV2Client(client) || !client.durableInbox) return readPromptAdmission(client, sessionId, messageId);
  const inbox = await client.listUndeliveredInput(sessionId);
  if (inbox.data?.some(({ id }) => id === messageId) || await hasAcceptedPromptMessage(client, sessionId, messageId)) return "accepted";
  return "unknown";
}

export function restoreUndeliveredInput(sessionId: string, owner: string, input: readonly UndeliveredInput[], active = true) {
  const state = useComposerStateStore.getState();
  const withdrawn = new Set(input.map((item) => item.id));
  const pending = state.pendingMessages[owner] ?? [];
  const sent = new Map(pending.map((item) => [item.serverMessageId ?? item.draft.messageId, item.composer]));
  const current: ComposerSessionState = active ? {
    draft: getComposerDraft(state, sessionId),
    attachments: getComposerAttachments(state, sessionId),
    mentions: getComposerMentions(state, sessionId),
    pasteParts: getComposerPasteParts(state, sessionId),
    revertMessageId: null,
  } : { draft: "", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null };
  const restored = composerWithWithdrawnFollowUps(current, input, sent);
  if (active) {
    state.setDraft(sessionId, restored.draft);
    state.setAttachments(sessionId, restored.attachments);
    state.setMentions(sessionId, restored.mentions);
    state.setPasteParts(sessionId, restored.pasteParts);
  }
  useComposerStateStore.setState((currentState) => ({
    pendingMessages: { ...currentState.pendingMessages,
      [owner]: (currentState.pendingMessages[owner] ?? []).filter((item) => !withdrawn.has(item.serverMessageId ?? item.draft.messageId ?? "")),
    },
    ...(active ? {} : { failedDrafts: { ...currentState.failedDrafts, [owner]: [...(currentState.failedDrafts[owner] ?? []), restored] } }),
  }));
}

export async function deleteInboxItem(client: OpencodeV2Client, sessionId: string, id: string): Promise<boolean> {
  const result = await client.cancelUndeliveredInput(sessionId, id);
  if (result.response?.status === 404 || result.response?.status === 409) return false;
  if (result.error !== undefined) unwrap(result);
  return true;
}

export async function withdrawDurableInbox(
  client: OpencodeV2Client,
  sessionId: string,
  restore: (input: UndeliveredInput[]) => void,
) {
  const listed = await client.listUndeliveredInput(sessionId);
  if (listed.response?.status === 404) return;
  const input = unwrap(listed);
  const withdrawn: UndeliveredInput[] = [];
  try {
    for (const item of input) {
      if (await deleteInboxItem(client, sessionId, item.id)) withdrawn.push(item);
    }
  } finally {
    if (withdrawn.length) restore(withdrawn);
  }
}
