import type { PersistentTurn } from "@/app/types";
import { sandboxSendDisposition } from "@/react-app/kernel/sandbox-transition";
import type { Session } from "@opencode-ai/sdk/v2/client";
import { create } from "zustand";
import { snapshotComposerSessionState, type ComposerSessionState } from "../surface/composer-state-store";
import type { NewSessionDestination } from "./new-session-destination";
import { createDraftFirstSend, FirstSendComputerError, publishDraftFirstSend } from "./draft-first-send";
import { usePendingComputerStore } from "../surface/composer/pending-computer-store";
import { useWorkbenchStore, workbenchSideChatsOf } from "./workbench-store";
import type { ResolvedWorkspaceEndpoint } from "@/app/lib/workspace-endpoint";
import { composerAutoSendScopeKey, type ComposerAutoSendPayload } from "../surface/composer-auto-send";
import { attemptFirstSubmit, blockFirstSubmit } from "@/app/lib/analytics";
import { firstSubmitErrorDetail, firstSubmitErrorReason } from "../sync/first-submit-error";

export type PendingConversation = {
  id: string;
  scope: string | null;
  destination: NewSessionDestination;
  submitted: ComposerSessionState;
  persistent?: PersistentTurn;
  computerDraftKey: string;
  bindingRevision?: string;
  phase: "creating" | "creation-failed" | "sandbox-deferred" | "persisted";
  error: unknown;
  sandboxNote?: string;
  sessionId?: string;
  unpublishedSessionId?: string;
  session?: Session;
  groupAssigned: boolean;
};

export const usePendingConversationStore = create<{ conversations: Record<string, PendingConversation> }>(() => ({ conversations: {} }));
const retries = new Map<string, () => Promise<void>>();
const assignments = new Map<string, Promise<void>>();

export function pendingConversationAutoSendPayload(entry: PendingConversation, endpoint: Pick<ResolvedWorkspaceEndpoint, "workspaceId" | "opencodeBaseUrl">, sessionId: string): ComposerAutoSendPayload {
  return {
    scopeKey: composerAutoSendScopeKey({ draftScope: entry.scope, workspaceId: endpoint.workspaceId, opencodeBaseUrl: endpoint.opencodeBaseUrl, sessionId }),
    composer: entry.submitted,
    ...(entry.persistent ? { persistent: entry.persistent } : {}),
    ...(entry.bindingRevision ? { bindingRevision: entry.bindingRevision } : {}),
  };
}

export function pendingConversationForRoute(conversations: Record<string, PendingConversation>, id: string | null, scope: string | null, workspaceId: string, preparingWorkspace = false) {
  const entry = id ? conversations[id] : undefined;
  return entry?.scope === scope && (entry.destination.workspaceId === workspaceId || preparingWorkspace) ? entry : undefined;
}

export function bindPendingConversationWorkspace(id: string, workspaceId: string) {
  const entry = usePendingConversationStore.getState().conversations[id];
  if (!entry || entry.sessionId || (entry.destination.workspaceId && entry.destination.workspaceId !== workspaceId)) throw new Error("Pending conversation destination changed.");
  update(id, { destination: { ...entry.destination, workspaceId } });
}

export function withPendingSessionPublication(lists: Record<string, Session[]>, conversations: Record<string, PendingConversation>, scope: string | null) {
  const next = { ...lists };
  for (const entry of Object.values(conversations)) {
    if (entry.scope !== scope) continue;
    const workspaceId = entry.destination.workspaceId;
    if (entry.unpublishedSessionId && next[workspaceId]) {
      next[workspaceId] = next[workspaceId].filter(session => session.id !== entry.unpublishedSessionId);
    }
    if (!entry.session) continue;
    if (!next[workspaceId]?.some((session) => session.id === entry.sessionId)) next[workspaceId] = [entry.session, ...(next[workspaceId] ?? [])];
  }
  return next;
}

export function withPendingGroupAssignments(assignments: Record<string, string>, conversations: Record<string, PendingConversation>, scope: string | null | undefined, workspaceId: string) {
  const next = { ...assignments };
  for (const entry of Object.values(conversations)) {
    if (entry.scope === scope && entry.destination.workspaceId === workspaceId && entry.sessionId && !entry.groupAssigned && entry.destination.groupId) next[entry.sessionId] = entry.destination.groupId;
  }
  return next;
}

export function publishPendingSideChat(entry: PendingConversation, session: Session, workspaceTitle?: string) {
  const parent = entry.destination.parent;
  if (!parent) return;
  const workbench = useWorkbenchStore.getState();
  const side = workbenchSideChatsOf(workbench, parent).find((chat) => chat.pendingConversationId === entry.id);
  if (!side) return;
  const tab = { workspaceId: entry.destination.workspaceId, workspaceTitle, sessionId: session.id, title: session.title };
  workbench.openTab(tab);
  useWorkbenchStore.getState().replaceSideChat(side, tab);
  useWorkbenchStore.getState().closeTab(side);
}

function update(id: string, patch: Partial<PendingConversation>) {
  usePendingConversationStore.setState((state) => {
    const current = state.conversations[id];
    return current ? { conversations: { ...state.conversations, [id]: { ...current, ...patch } } } : state;
  });
}

export function beginPendingConversation(input: Pick<PendingConversation, "scope" | "destination" | "submitted" | "persistent">, draftKey?: string | null) {
  if (!input.scope) throw new Error("Wait for your account to finish loading before sending.");
  const id = crypto.randomUUID();
  const computerDraftKey = `pending-conversation:${id}`;
  const conversation: PendingConversation = {
    ...input, id, submitted: snapshotComposerSessionState(input.submitted), computerDraftKey,
    phase: "creating", error: null, groupAssigned: !input.destination.groupId,
  };
  if (draftKey) {
    const choices = usePendingComputerStore.getState();
    const choice = choices.choices[draftKey];
    if (choice) {
      choices.choose(computerDraftKey, choice);
      choices.clear(draftKey);
    }
  }
  usePendingConversationStore.setState((state) => ({ conversations: { ...state.conversations, [id]: conversation } }));
  return conversation;
}

export function createPendingConversation<T extends { session: Session }>(
  id: string,
  create: () => Promise<T>,
  publish: (created: T) => void,
  applyComputer?: (created: T, draftKey: string, retry: boolean) => Promise<void | string>,
) {
  const once = createDraftFirstSend<T>();
  const run = () => {
    const current = usePendingConversationStore.getState().conversations[id];
    if (!current || current.phase === "persisted") return Promise.resolve();
    update(id, { phase: "creating", error: null, sandboxNote: undefined });
    return once.run(id, create, (created) => publishDraftFirstSend(() => {
      update(id, { phase: "persisted", unpublishedSessionId: undefined, sessionId: created.session.id, session: created.session, error: null });
      publish(created);
      retries.delete(id);
    }, applyComputer && (async () => {
      update(id, { unpublishedSessionId: created.session.id });
      const bindingRevision = await applyComputer(created, current.computerDraftKey, current.unpublishedSessionId === created.session.id);
      if (bindingRevision) update(id, { bindingRevision });
    }))).catch((error: unknown) => {
      if (usePendingConversationStore.getState().conversations[id]?.sessionId) {
        update(id, { error });
        return;
      }
      blockFirstSubmit(firstSubmitErrorReason(error), firstSubmitErrorDetail(error));
      if (!(error instanceof FirstSendComputerError)) {
        const disposition = sandboxSendDisposition(error);
        if (disposition.kind === "deferred") {
          update(id, { phase: "sandbox-deferred", sandboxNote: disposition.note });
          return;
        }
      }
      update(id, { phase: "creation-failed", error });
    });
  };
  retries.set(id, run);
  return run();
}

export function discardPendingSideChat(id: string) {
  const entry = usePendingConversationStore.getState().conversations[id];
  if (!entry?.destination.parent || entry.phase === "creating" || entry.phase === "persisted") return false;
  retries.delete(id);
  usePendingComputerStore.getState().clear(entry.computerDraftKey);
  for (const attachment of entry.submitted.attachments) if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  usePendingConversationStore.setState((state) => {
    const conversations = { ...state.conversations };
    delete conversations[id];
    return { conversations };
  });
  return true;
}

export function retryPendingConversation(id: string, submitted?: ComposerSessionState, persistent?: PersistentTurn) {
  if (!submitted && retries.has(id)) attemptFirstSubmit();
  if (submitted) update(id, { submitted: snapshotComposerSessionState(submitted), persistent });
  return retries.get(id)?.() ?? Promise.resolve();
}

export function acknowledgePendingSession(scope: string | null, workspaceId: string, sessionId: string) {
  for (const entry of Object.values(usePendingConversationStore.getState().conversations)) {
    if (entry.scope === scope && entry.destination.workspaceId === workspaceId && entry.sessionId === sessionId && entry.session) update(entry.id, { session: undefined });
  }
}

export async function ensurePendingConversationGroup(scope: string | null, workspaceId: string, sessionId: string, assign: (workspaceId: string, sessionId: string, groupId: string) => Promise<void>) {
  const entry = Object.values(usePendingConversationStore.getState().conversations).find((item) => item.scope === scope && item.destination.workspaceId === workspaceId && item.sessionId === sessionId);
  if (!entry || entry.groupAssigned || !entry.destination.groupId) return;
  const pending = assignments.get(entry.id);
  if (pending) return pending;
  const groupId = entry.destination.groupId;
  const request = Promise.resolve().then(() => assign(workspaceId, sessionId, groupId)).then(() => {
    update(entry.id, { groupAssigned: true, error: null });
  }).catch((error: unknown) => {
    update(entry.id, { error });
    const failure = new Error(error instanceof Error ? error.message : "Group assignment failed", { cause: error });
    failure.name = "SessionGroupAssignmentError";
    throw failure;
  }).finally(() => assignments.delete(entry.id));
  assignments.set(entry.id, request);
  return request;
}
