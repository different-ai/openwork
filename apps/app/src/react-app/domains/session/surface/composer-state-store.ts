import { create } from "zustand";
import type { AutoAccessWall } from "@/app/lib/inference-access";

import { createPromptMessageID } from "../../../../app/lib/opencode";
import type { ComposerAttachment, ComposerDraft } from "../../../../app/types";
import type { ComposerMentionKind } from "./composer/mention-encoding";

export type QueuedComposerItem = {
  id: string;
  draft: ComposerDraft;
  attachmentNames?: string[];
  held?: "binding_changed" | "not_sent";
  steer?: { owner: string; generation: number; agent: string | null; order?: number };
};

export type ComposerPastePart = {
  id: string;
  label: string;
  text: string;
  lines: number;
};

export type ComposerSessionState = {
  draft: string;
  plainTextOnly?: boolean;
  attachments: ComposerAttachment[];
  mentions: Record<string, ComposerMentionKind>;
  pasteParts: ComposerPastePart[];
  revertMessageId: string | null;
};

export function snapshotComposerSessionState(state: ComposerSessionState): ComposerSessionState {
  return {
    draft: state.draft,
    ...(state.plainTextOnly ? { plainTextOnly: true } : {}),
    attachments: state.attachments.map((attachment) => ({ ...attachment })),
    mentions: { ...state.mentions },
    pasteParts: state.pasteParts.map((part) => ({ ...part })),
    revertMessageId: state.revertMessageId,
  };
}

export type ComposerStateStore = {
  failedDrafts: Record<string, ComposerSessionState[]>;
  pendingMessages: Record<string, {
    draft: ComposerDraft & { messageId: string };
    composer: ComposerSessionState;
    previousMessageIds: string[];
    submissionMessageIds: readonly string[];
    serverMessageId?: string;
    preparedText?: string;
    settled: boolean;
    heldForDelivery?: boolean;
    autoAccessWall?: AutoAccessWall;
  }[]>;
  settleAutoAccessWall: (owner: string, messageId: string, wall: AutoAccessWall) => void;
  pendingFocusSessionId: string | null;
  sessions: Record<string, ComposerSessionState>;
  queuedDrafts: Record<string, QueuedComposerItem[]>;
  setDraft: (sessionId: string, draft: string) => void;
  replaceDraft: (sessionId: string, draft: string, revertMessageId?: string | null) => void;
  hydrateDraft: (sessionId: string, draft: string) => void;
  clearRevertTarget: (sessionId: string) => void;
  setAttachments: (sessionId: string, attachments: ComposerAttachment[]) => void;
  setMentions: (sessionId: string, mentions: Record<string, ComposerMentionKind>) => void;
  setPasteParts: (sessionId: string, pasteParts: ComposerPastePart[]) => void;
  appendQueuedDraft: (sessionId: string, draft: ComposerDraft, steer?: QueuedComposerItem["steer"]) => void;
  requestQueuedDraftSend: (sessionId: string, id: string, steer: NonNullable<QueuedComposerItem["steer"]>) => void;
  removeQueuedDraft: (sessionId: string, id: string) => void;
  updateQueuedDraft: (sessionId: string, id: string, draft: ComposerDraft) => void;
  reorderQueuedDrafts: (sessionId: string, ids: string[]) => void;
  clearQueuedDrafts: (sessionId: string) => void;
  prependQueuedDrafts: (sessionId: string, items: QueuedComposerItem[]) => void;
  clearSession: (sessionId: string) => void;
};

const EMPTY_ATTACHMENTS: ComposerAttachment[] = [];
const EMPTY_MENTIONS: Record<string, ComposerMentionKind> = {};
const EMPTY_PASTE_PARTS: ComposerPastePart[] = [];
const EMPTY_QUEUED_DRAFTS: QueuedComposerItem[] = [];
const composerSessionDraftScopes = new Map<string, string>();
let queuedSteerOrder = 0;

export function claimComposerSessionDraftScope(sessionId: string, scopeKey: string) {
  const session = sessionId.trim();
  if (!session) return;
  composerSessionDraftScopes.set(session, scopeKey);
}

export function releaseComposerSessionDraftScope(sessionId: string, expected: string) {
  if (composerSessionDraftScopes.get(sessionId.trim()) === expected) composerSessionDraftScopes.delete(sessionId.trim());
}

export function getComposerSessionDraftScope(sessionId: string) {
  return composerSessionDraftScopes.get(sessionId.trim()) ?? null;
}

export function composerSessionHasContent(state: ComposerSessionState | undefined) {
  return Boolean(state && (state.draft || state.attachments.length || Object.keys(state.mentions).length || state.pasteParts.length || state.revertMessageId));
}

export function failedComposerLocation(state: Pick<ComposerStateStore, "sessions" | "failedDrafts">, sessionId: string, owner: string, draft: ComposerSessionState) {
  if (state.sessions[sessionId] === draft) return "composer";
  if (state.failedDrafts[owner]?.includes(draft)) return "failedDrafts";
  return null;
}

export function consumeFailedComposer(sessionId: string, owner: string, draft: ComposerSessionState) {
  const state = useComposerStateStore.getState();
  const location = failedComposerLocation(state, sessionId, owner, draft);
  if (location === "failedDrafts") {
    useComposerStateStore.setState({ failedDrafts: { ...state.failedDrafts, [owner]: (state.failedDrafts[owner] ?? []).filter((entry) => entry !== draft) } });
  }
  return location;
}

export function restoreFailedComposer(input: {
  sessionId: string; owner: string; draft: ComposerSessionState; cleared: ComposerSessionState | undefined; scope: string | null;
}) {
  const { sessionId, owner, draft, cleared, scope } = input;
  const state = useComposerStateStore.getState();
  const existing = failedComposerLocation(state, sessionId, owner, draft);
  if (existing) return existing;
  if (!draft.plainTextOnly && !composerSessionHasContent(cleared) && state.sessions[sessionId] === cleared && getComposerSessionDraftScope(sessionId) === scope) {
    useComposerStateStore.setState({ sessions: { ...state.sessions, [sessionId]: draft } });
    return "composer";
  }
  useComposerStateStore.setState({ failedDrafts: { ...state.failedDrafts, [owner]: [...(state.failedDrafts[owner] ?? []), draft] } });
  return "failedDrafts";
}

export function persistableComposerDraftText(text: string) {
  return text.replace(/\[attachment [^\]]+\]/g, "");
}

export function composerDraftNeedsHydration(input: {
  claimedScopeKey: string | null;
  nextScopeKey: string;
  currentText: string;
  storedText: string;
  currentHasAttachments?: boolean;
}) {
  if (input.claimedScopeKey !== input.nextScopeKey) return true;
  const currentText = persistableComposerDraftText(input.currentText);
  if (currentText.length > 0 || input.currentHasAttachments) return false;
  return currentText !== input.storedText;
}

function createEmptyComposerSession(): ComposerSessionState {
  return {
    draft: "",
    attachments: [],
    mentions: {},
    pasteParts: [],
    revertMessageId: null,
  };
}

function getWritableSession(state: ComposerStateStore, sessionId: string): ComposerSessionState {
  return state.sessions[sessionId] ?? createEmptyComposerSession();
}

function createQueuedItem(draft: ComposerDraft, id?: string): QueuedComposerItem {
  return { id: id ?? crypto.randomUUID(), draft: { ...draft, messageId: draft.messageId ?? createPromptMessageID() } };
}

export const useComposerStateStore = create<ComposerStateStore>((set) => ({
  failedDrafts: {},
  pendingMessages: {},
  settleAutoAccessWall: (owner, messageId, wall) => set((state) => {
    const pending = state.pendingMessages[owner];
    if (!pending?.some((item) => item.draft.messageId === messageId)) return state;
    return { pendingMessages: { ...state.pendingMessages, [owner]: pending.map((item) => item.draft.messageId === messageId
      ? { ...item, settled: true, autoAccessWall: wall } : item) } };
  }),
  pendingFocusSessionId: null,
  sessions: {},
  queuedDrafts: {},
  setDraft: (sessionId, draft) => set((state) => {
    const current = getWritableSession(state, sessionId);
    const revertMessageId = draft ? current.revertMessageId : null;
    if (current.draft === draft && current.revertMessageId === revertMessageId) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, draft, revertMessageId } } };
  }),
  replaceDraft: (sessionId, draft, revertMessageId = null) => set((state) => {
    const current = getWritableSession(state, sessionId);
    const target = revertMessageId?.trim() || null;
    if (current.draft === draft && current.revertMessageId === target) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, draft, revertMessageId: target } } };
  }),
  hydrateDraft: (sessionId, draft) => set((state) => {
    const current = state.sessions[sessionId];
    if (!draft) {
      if (!current) return state;
      const sessions = { ...state.sessions };
      delete sessions[sessionId];
      return { sessions };
    }
    if (
      current?.draft === draft
      && current.attachments.length === 0
      && Object.keys(current.mentions).length === 0
      && current.pasteParts.length === 0
      && current.revertMessageId === null
    ) return state;
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { ...createEmptyComposerSession(), draft },
      },
    };
  }),
  clearRevertTarget: (sessionId) => set((state) => {
    const current = state.sessions[sessionId];
    if (!current?.revertMessageId) return state;
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: { ...current, revertMessageId: null },
      },
    };
  }),
  setAttachments: (sessionId, attachments) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.attachments === attachments) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, attachments } } };
  }),
  setMentions: (sessionId, mentions) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.mentions === mentions) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, mentions } } };
  }),
  setPasteParts: (sessionId, pasteParts) => set((state) => {
    const current = getWritableSession(state, sessionId);
    if (current.pasteParts === pasteParts) return state;
    return { sessions: { ...state.sessions, [sessionId]: { ...current, pasteParts } } };
  }),
  appendQueuedDraft: (sessionId, draft, steer) => set((state) => {
    const current = state.queuedDrafts[sessionId] ?? EMPTY_QUEUED_DRAFTS;
    const item = createQueuedItem(draft);
    return { queuedDrafts: { ...state.queuedDrafts, [sessionId]: [...current, steer ? { ...item, steer: { ...steer, order: ++queuedSteerOrder } } : item] } };
  }),
  requestQueuedDraftSend: (sessionId, id, steer) => set((state) => {
    const current = state.queuedDrafts[sessionId];
    const item = current?.find((item) => item.id === id);
    if (!current || !item) return state;
    if (item.steer && (item.steer.owner !== steer.owner || item.steer.generation !== steer.generation)) return state;
    const requested = item.steer ? item : { ...item, steer: { ...steer, order: ++queuedSteerOrder } };
    return { queuedDrafts: { ...state.queuedDrafts, [sessionId]: current.map((item) => item.id === id ? requested : item) } };
  }),
  removeQueuedDraft: (sessionId, id) => set((state) => {
    const current = state.queuedDrafts[sessionId];
    if (!current) return state;
    const next = current.filter((item) => item.id !== id);
    if (next.length === current.length) return state;
    if (next.length > 0) return { queuedDrafts: { ...state.queuedDrafts, [sessionId]: next } };
    const queuedDrafts = { ...state.queuedDrafts };
    delete queuedDrafts[sessionId];
    return { queuedDrafts };
  }),
  updateQueuedDraft: (sessionId, id, draft) => set((state) => {
    const current = state.queuedDrafts[sessionId];
    if (!current) return state;
    let changed = false;
    const next = current.map((item) => {
      if (item.id !== id) return item;
      changed = true;
      return { ...item, draft: { ...draft, messageId: item.draft.messageId } };
    });
    if (!changed) return state;
    return { queuedDrafts: { ...state.queuedDrafts, [sessionId]: next } };
  }),
  reorderQueuedDrafts: (sessionId, ids) => set((state) => {
    const current = state.queuedDrafts[sessionId];
    if (!current || current.length === 0) return state;
    if (ids.length !== current.length) return state;
    if (current.every((item, index) => item.id === ids[index])) return state;
    const byId = new Map(current.map((item) => [item.id, item]));
    const next: QueuedComposerItem[] = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) return state;
      byId.delete(id);
      next.push(item);
    }
    const requested = next.filter((item) => item.steer);
    const pending = next.filter((item) => !item.steer);
    const prioritized = [...requested, ...pending];
    if (current.every((item, index) => item === prioritized[index])) return state;
    for (const item of requested) queuedSteerOrder = Math.max(queuedSteerOrder, item.steer?.order ?? 0);
    const reordered = prioritized.map((item) => item.steer
      ? { ...item, steer: { ...item.steer, order: ++queuedSteerOrder } }
      : item);
    return { queuedDrafts: { ...state.queuedDrafts, [sessionId]: reordered } };
  }),
  clearQueuedDrafts: (sessionId) => set((state) => {
    if (!state.queuedDrafts[sessionId]) return state;
    const queuedDrafts = { ...state.queuedDrafts };
    delete queuedDrafts[sessionId];
    return { queuedDrafts };
  }),
  prependQueuedDrafts: (sessionId, items) => set((state) => {
    if (items.length === 0) return state;
    const current = state.queuedDrafts[sessionId] ?? EMPTY_QUEUED_DRAFTS;
    return { queuedDrafts: { ...state.queuedDrafts, [sessionId]: [...items.map((item) => ({ ...item, ...createQueuedItem(item.draft, item.id) })), ...current] } };
  }),
  clearSession: (sessionId) => set((state) => {
    if (!state.sessions[sessionId]) return state;
    const sessions = { ...state.sessions };
    delete sessions[sessionId];
    return { sessions };
  }),
}));

export function getComposerDraft(state: ComposerStateStore, sessionId: string): string {
  return state.sessions[sessionId]?.draft ?? "";
}

export function getComposerAttachments(state: ComposerStateStore, sessionId: string): ComposerAttachment[] {
  return state.sessions[sessionId]?.attachments ?? EMPTY_ATTACHMENTS;
}

export function getComposerMentions(state: ComposerStateStore, sessionId: string): Record<string, ComposerMentionKind> {
  return state.sessions[sessionId]?.mentions ?? EMPTY_MENTIONS;
}

export function getComposerPasteParts(state: ComposerStateStore, sessionId: string): ComposerPastePart[] {
  return state.sessions[sessionId]?.pasteParts ?? EMPTY_PASTE_PARTS;
}

export function getComposerQueuedDrafts(state: ComposerStateStore, sessionId: string): QueuedComposerItem[] {
  return state.queuedDrafts[sessionId] ?? EMPTY_QUEUED_DRAFTS;
}

export function splitQueuedDraftsByPriority(items: readonly QueuedComposerItem[]) {
  const requested = items.filter((item) => item.steer).sort((left, right) => (left.steer?.order ?? 0) - (right.steer?.order ?? 0));
  const pending = items.filter((item) => !item.steer);
  return { requested, pending };
}

export function getNextComposerQueuedDraft(state: ComposerStateStore, sessionId: string, owner: string | undefined, generation: number): QueuedComposerItem | undefined {
  const { requested, pending } = splitQueuedDraftsByPriority(getComposerQueuedDrafts(state, sessionId));
  return requested.find((item) => item.steer?.owner === owner && item.steer?.generation === generation) ?? pending[0];
}

export function getComposerRevertMessageId(state: ComposerStateStore, sessionId: string): string | null {
  return state.sessions[sessionId]?.revertMessageId ?? null;
}
