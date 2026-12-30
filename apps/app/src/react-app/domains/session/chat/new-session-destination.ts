import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";
import { NEW_TASK_DRAFT_SESSION_ID, sessionDraftScopeKey } from "../sync/draft-store";
import { useWorkbenchStore, workbenchSideChatsOf, type OpenSideChatOptions, type WorkbenchSessionTab } from "./workbench-store";
import type { ComposerSessionState } from "../surface/composer-state-store";
import { encodeComposerMentionValue } from "../surface/composer/mention-encoding";

export type NewSessionDestination = {
  workspaceId: string;
  groupId?: string;
  sectionId?: string;
  parent?: WorkbenchSessionTab;
  sideDraftId?: string;
};

export function newSessionDraftSlot(destination: NewSessionDestination): string {
  if (destination.sectionId) return `${NEW_TASK_DRAFT_SESSION_ID}${JSON.stringify([destination.groupId ?? null, null, destination.sectionId])}`;
  if (!destination.groupId && !destination.parent) return NEW_TASK_DRAFT_SESSION_ID;
  const slot = [destination.groupId ?? null, destination.parent?.sessionId ?? null];
  if (destination.parent && destination.sideDraftId) slot.push(destination.sideDraftId);
  return `${NEW_TASK_DRAFT_SESSION_ID}${JSON.stringify(slot)}`;
}

export function newSessionDraftOwnerKey(scope: string | null | undefined, destination: NewSessionDestination) {
  if (!destination.workspaceId && scope?.trim()) {
    return JSON.stringify(["unassigned", scope, newSessionDraftSlot(destination)]);
  }
  return sessionDraftScopeKey(scope, destination.workspaceId, newSessionDraftSlot(destination));
}

export function draftHasWorkspaceFiles(state: Pick<ComposerSessionState, "attachments" | "draft" | "mentions">) {
  const hasFileMentions = Object.entries(state.mentions).some(([value, kind]) => kind === "file" && state.draft.includes(`@${encodeComposerMentionValue(value)}`));
  return state.attachments.length > 0 || hasFileMentions || /file:\/\//i.test(state.draft);
}

export function draftWorkspaceChangeBlocked(source: string, destination: string, state: ComposerSessionState) {
  if (source === destination) return false;
  return draftHasWorkspaceFiles(state);
}

export function openSideChatDraft(destination: NewSessionDestination & { parent: WorkbenchSessionTab }, options?: OpenSideChatOptions & {
  reuseDraft?: (pane: WorkbenchSessionTab) => boolean;
}) {
  const workbench = useWorkbenchStore.getState();
  const drafts = workbenchSideChatsOf(workbench, destination.parent).filter(chat => chat.draftDestination);
  const slot = newSessionDraftSlot(destination);
  const reusable = drafts.find(chat => !chat.pendingConversationId && chat.draftDestination?.groupId === destination.groupId
    && (options?.reuseDraft?.(chat) ?? chat.sessionId === slot));
  const next = !reusable && drafts.some(chat => chat.sessionId === slot)
    ? { ...destination, sideDraftId: crypto.randomUUID() } : destination;
  const tab = reusable ?? {
    workspaceId: destination.parent.workspaceId,
    workspaceTitle: destination.parent.workspaceTitle,
    sessionId: newSessionDraftSlot(next),
    title: "Draft",
    draftDestination: next,
  };
  workbench.openSideChatForOwner(destination.parent, tab, { activateOwner: options?.activateOwner });
  return tab;
}

export function openNewSessionDraft(destination: NewSessionDestination, navigate: (path: string) => void) {
  if (destination.parent) {
    openSideChatDraft({ ...destination, parent: destination.parent });
    return;
  }
  const workbench = useWorkbenchStore.getState();
  workbench.focusPane("primary");
  const query = new URLSearchParams();
  if (destination.groupId) query.set("draftGroup", destination.groupId);
  if (destination.sectionId) query.set("draftSection", destination.sectionId);
  navigate(`${workspaceSessionRoute(destination.workspaceId)}${query.size ? `?${query}` : ""}`);
}
